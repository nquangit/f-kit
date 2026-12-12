import { Java, installJavaMethodHook, type JavaMethodHookHandle, type JavaMethodImplementation } from "./android/java.js";
import type { Logger } from "./core/logger.js";
import { listObjCClasses } from "./ios/inspection.js";
import { ObjC, objcMethodLabel, resolveObjCMethod, type ResolvedObjCMethod } from "./ios/objc.js";
import { serializeError, type JsonValue } from "./core/serialization.js";
import {
  createTraceLimiter,
  formatJavaArguments,
  formatJavaBacktrace,
  formatJavaValue,
  formatNativeArguments,
  formatObjCArguments,
  formatObjCReturnValue,
  resolveJavaTraceOptions,
  resolveNativeTraceOptions,
  resolveObjCTraceOptions,
  type JavaTraceOptions,
  type NativeTraceOptions,
  type ObjCTraceOptions
} from "./repl-format.js";

/**
 * Lazy namespaces for Frida's REPL. Its completer runs `Object.getOwnPropertyNames(<expr before the dot>)`,
 * so a Proxy whose `ownKeys` lists modules/exports/classes/methods gives tab completion at every level.
 * `toJSON` keeps printing a node cheap: Frida's value encoder uses it instead of walking every key.
 */
export type BrowseNode = Record<string, unknown>;

type Entries = Map<string, () => unknown>;

export interface NativeExportNode {
  module: string;
  name: string;
  address: NativePointer;
  hook(callbacks: InvocationListenerCallbacks): InvocationListener | null;
  trace(options?: number | NativeTraceOptions): InvocationListener | null;
}

export interface JavaMethodNode {
  className: string;
  method: string;
  overloads: string[][];
  hook(implementation: JavaMethodImplementation, overload?: string[]): number;
  trace(options?: JavaTraceOptions): number;
}

export interface ObjCMethodNode {
  className: string;
  /** Frida-style name: `"- fileExistsAtPath:"`. */
  method: string;
  types: string;
  address: NativePointer;
  hook(callbacks: InvocationListenerCallbacks): InvocationListener | null;
  trace(options?: ObjCTraceOptions): InvocationListener | null;
}

export interface BrowseHooks {
  hookNative(address: NativePointer, callbacks: InvocationListenerCallbacks): InvocationListener | null;
  trackJava(handle: JavaMethodHookHandle): void;
  logger: Logger;
}

function browseNode(load: () => Entries, summary: () => JsonValue): BrowseNode {
  return new Proxy(Object.create(null) as BrowseNode, {
    ownKeys: () => [...load().keys()],
    has: (_target, key) => typeof key === "string" && load().has(key),
    getOwnPropertyDescriptor(_target, key) {
      const factory = typeof key === "string" ? load().get(key) : undefined;
      return factory === undefined
        ? undefined
        : { configurable: true, enumerable: true, get: factory };
    },
    get(_target, key) {
      if (key === "toJSON") {
        return summary;
      }
      return typeof key === "string" ? load().get(key)?.() : undefined;
    }
  });
}

/** Tab-completion key for a module/export name: `libc.so` -> `libc_so`. */
export function toCompletionKey(name: string): string {
  const key = name.replace(/[^\w$]/g, "_");
  return /^\d/.test(key) ? `_${key}` : key;
}

export function createNativeBrowser(hooks: BrowseHooks): BrowseNode {
  const moduleNodes = new Map<string, BrowseNode>();

  return browseNode(() => {
    const entries: Entries = new Map();
    for (const module of Process.enumerateModules()) {
      const key = toCompletionKey(module.name);
      // shortcut: two modules whose names sanitize to the same key keep only the first; use $fk.native.functions() for the other.
      if (!entries.has(key)) {
        entries.set(key, () => moduleNode(module, moduleNodes, hooks));
      }
    }
    return entries;
  }, () => ({ hint: "$fk.mods.<module>.<export>.trace()", modules: Process.enumerateModules().length }));
}

function moduleNode(module: Module, cache: Map<string, BrowseNode>, hooks: BrowseHooks): BrowseNode {
  const cached = cache.get(module.path);
  if (cached !== undefined) {
    return cached;
  }

  let exports: Entries | null = null;
  const node = browseNode(() => {
    if (exports === null) {
      exports = new Map();
      for (const item of module.enumerateExports()) {
        const key = toCompletionKey(item.name);
        if (item.type === "function" && !exports.has(key)) {
          const address = item.address;
          exports.set(key, () => exportNode(module.name, item.name, address, hooks));
        }
      }
    }
    return exports;
  }, () => ({
    name: module.name,
    base: module.base.toString(),
    size: module.size,
    path: module.path
  }));
  cache.set(module.path, node);
  return node;
}

function exportNode(moduleName: string, name: string, address: NativePointer, hooks: BrowseHooks): NativeExportNode {
  return {
    module: moduleName,
    name,
    address,
    hook: callbacks => hooks.hookNative(address, callbacks),
    trace: options => traceNativeExport(moduleName, name, address, hooks, options)
  };
}

export function traceNativeExport(
  moduleName: string,
  name: string,
  address: NativePointer,
  hooks: BrowseHooks,
  options: number | NativeTraceOptions = {}
): InvocationListener | null {
  const resolved = resolveNativeTraceOptions(options);
  const label = `${moduleName}!${name}`;
  const shouldLog = createTraceLimiter(resolved.maxPerSecond, label, hooks.logger);
  const enabled = Symbol("frida-kit-trace-enabled");
  return hooks.hookNative(address, {
    onEnter(args) {
      const state = this as InvocationContext & Record<symbol, boolean>;
      state[enabled] = (resolved.threadId === undefined || resolved.threadId === this.threadId) && shouldLog();
      if (!state[enabled]) {
        return;
      }
      hooks.logger.info(`-> ${label}`, {
        ...formatNativeArguments(args, this.context, resolved, hooks.logger),
        thread: this.threadId
      });
    },
    onLeave(retval) {
      const state = this as InvocationContext & Record<symbol, boolean>;
      if (state[enabled]) {
        hooks.logger.info(`<- ${label}`, { retval: safeString(retval), thread: this.threadId });
      }
    }
  });
}

const classListTtlMs = 10_000;

export function createJavaBrowser(hooks: BrowseHooks): BrowseNode {
  let classes: string[] = [];
  let loadedAt = 0;
  const loadClasses = (): string[] => {
    // shortcut: the loaded-class list is refreshed at most every 10 s; classes loaded later show up after that.
    if (Date.now() - loadedAt > classListTtlMs) {
      classes = runJava(() => Java.enumerateLoadedClassesSync(), [] as string[], hooks.logger);
      loadedAt = Date.now();
    }
    return classes;
  };

  return packageNode("", loadClasses, hooks);
}

function packageNode(prefix: string, loadClasses: () => string[], hooks: BrowseHooks): BrowseNode {
  const load = (): Entries => {
    const classNames = new Set(loadClasses());
    const entries: Entries = new Map();
    const start = prefix.length === 0 ? 0 : prefix.length + 1;
    for (const className of classNames) {
      if (prefix.length > 0 && !className.startsWith(`${prefix}.`)) {
        continue;
      }
      const dot = className.indexOf(".", start);
      const segment = className.slice(start, dot === -1 ? undefined : dot);
      const fullName = prefix.length === 0 ? segment : `${prefix}.${segment}`;
      if (segment.length === 0 || entries.has(segment)) {
        continue;
      }
      // shortcut: a name that is both a class and a package resolves to the class.
      entries.set(segment, classNames.has(fullName)
        ? () => classNode(fullName, hooks)
        : () => packageNode(fullName, loadClasses, hooks));
    }
    return entries;
  };
  return browseNode(load, () => ({ package: prefix.length === 0 ? "(root)" : prefix }));
}

function classNode(className: string, hooks: BrowseHooks): BrowseNode {
  let methods: Entries | null = null;
  return browseNode(() => {
    if (methods === null) {
      const names = runJava(() => {
        const klass = Java.use(className) as unknown as { class: JavaReflectClass };
        const found = new Set<string>();
        for (const method of klass.class.getDeclaredMethods()) {
          found.add(String(method.getName()));
        }
        if (klass.class.getDeclaredConstructors().length > 0) {
          found.add("$init");
        }
        return [...found].sort();
      }, [] as string[], hooks.logger);
      methods = new Map([["$use", () => runJava(() => Java.use(className), null, hooks.logger)]]);
      for (const name of names) {
        methods.set(name, () => javaMethodNode(className, name, hooks));
      }
    }
    return methods;
  }, () => ({ className, hint: "<method>.trace() / .hook(fn) / $use" }));
}

interface JavaReflectClass {
  getDeclaredMethods(): { getName(): unknown }[];
  getDeclaredConstructors(): unknown[];
}

interface JavaOverloadInfo {
  argumentTypes: { className: string }[];
  returnType?: { className: string };
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

function overloadsOf(className: string, method: string, logger: Logger): JavaOverloadInfo[] {
  return runJava(() => {
    const dispatcher = (Java.use(className) as unknown as Record<string, { overloads?: JavaOverloadInfo[] }>)[method];
    return dispatcher?.overloads ?? [];
  }, [] as JavaOverloadInfo[], logger);
}

function javaMethodNode(className: string, method: string, hooks: BrowseHooks): JavaMethodNode {
  const install = (implementationFor: (overload: JavaOverloadInfo, types: string[]) => JavaMethodImplementation,
    only?: string[]): number => runJava(() => {
    let count = 0;
    for (const overload of overloadsOf(className, method, hooks.logger)) {
      const types = overload.argumentTypes.map(type => type.className);
      if (only !== undefined && types.join(",") !== only.join(",")) {
        continue;
      }
      const handle = installJavaMethodHook({
        className,
        methodName: method,
        overload: types,
        implementation: implementationFor(overload, types),
        logger: hooks.logger
      });
      if (handle !== null) {
        hooks.trackJava(handle);
        count += 1;
      }
    }
    return count;
  }, 0, hooks.logger);

  return {
    className,
    method,
    get overloads() {
      return overloadsOf(className, method, hooks.logger).map(overload => overload.argumentTypes.map(type => type.className));
    },
    hook: (implementation, overload) => install(() => implementation, overload),
    trace: (options = {}) => {
      const resolved = resolveJavaTraceOptions(options);
      const rateLabel = `${className}.${method}`;
      const shouldLog = createTraceLimiter(resolved.maxPerSecond, rateLabel, hooks.logger);
      return install((overload, types) => function (this: unknown, ...args: unknown[]) {
        const label = `${className}.${method}(${types.join(", ")})`;
        let enabled = false;
        try {
          enabled = shouldLog();
          if (enabled) {
            hooks.logger.info(`-> ${label}`, {
              args: formatJavaArguments(args, types),
              ...(resolved.backtrace ? { backtrace: formatJavaBacktrace() } : {})
            });
          }
        } catch (error) {
          hooks.logger.warn(`${label}: failed to format trace arguments`, { error: safeString(error) });
        }

        // Calling the overload from inside its own replacement reaches the original implementation.
        const result = overload.call(this, ...args);
        if (enabled) {
          try {
            hooks.logger.info(`<- ${label}`, {
              result: formatJavaValue(result, overload.returnType?.className)
            });
          } catch (error) {
            hooks.logger.warn(`${label}: failed to format trace result`, { error: safeString(error) });
          }
        }
        return result;
      });
    }
  };
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch (error) {
    return `<toString failed: ${error instanceof Error ? error.message : String(error)}>`;
  }
}

function runJava<T>(fn: () => T, fallback: T, logger: Logger): T {
  if (!Java.available) {
    // debug, not warn: the REPL completer calls this on every <tab> in non-Java processes.
    logger.debug("Java VM is not available in this process");
    return fallback;
  }
  let result = fallback;
  try {
    Java.performNow(() => {
      result = fn();
    });
  } catch (error) {
    logger.error("Java REPL helper failed", serializeError(error));
  }
  return result;
}

/**
 * `$fk.objc.<Class>.<method>`: instance methods `- foo:bar:` appear as `foo_bar_`, class methods
 * `+ foo` as `$foo`, and `$class` returns the `ObjC.classes` wrapper.
 */
export function createObjCBrowser(hooks: BrowseHooks): BrowseNode {
  let entries: Entries = new Map();
  let loadedAt = 0;
  const load = (): Entries => {
    // shortcut: the class list is refreshed at most every 10 s, like the Java browser.
    if (Date.now() - loadedAt > classListTtlMs) {
      entries = new Map();
      if (ObjC.available) {
        try {
          for (const className of listObjCClasses({ scope: "all" })) {
            const key = toCompletionKey(className);
            if (!entries.has(key)) {
              entries.set(key, () => objcClassNode(className, hooks));
            }
          }
        } catch (error) {
          hooks.logger.error("Objective-C class enumeration failed", serializeError(error));
        }
      }
      loadedAt = Date.now();
    }
    return entries;
  };
  return browseNode(load, () => ({
    hint: "$fk.objc.<Class>.<method>.trace()",
    available: ObjC.available
  }));
}

/** `- foo:bar:` -> `foo_bar_`, `+ foo` -> `$foo`. */
export function objcMethodKey(method: string): string {
  const match = /^([+-])\s*(.+)$/.exec(method.trim());
  const selector = (match?.[2] ?? method).replace(/[^\w$]/g, "_");
  return match?.[1] === "+" ? `$${selector}` : selector;
}

function objcClassNode(className: string, hooks: BrowseHooks): BrowseNode {
  let methods: Entries | null = null;
  return browseNode(() => {
    if (methods === null) {
      const loaded: Entries = new Map([["$class", () => ObjC.classes[className] ?? null]]);
      let names: string[] = [];
      try {
        names = [...(ObjC.classes[className]?.$ownMethods ?? [])].sort();
      } catch (error) {
        hooks.logger.debug("Objective-C method enumeration failed", { className, error: serializeError(error) });
      }
      for (const name of names) {
        const key = objcMethodKey(name);
        if (!loaded.has(key)) {
          loaded.set(key, () => objcMethodNode(className, name, hooks));
        }
      }
      methods = loaded;
    }
    return methods;
  }, () => ({ className, hint: "<method>.trace() / .hook(callbacks) / $class" }));
}

function objcMethodNode(className: string, method: string, hooks: BrowseHooks): ObjCMethodNode | null {
  const resolved = resolveObjCMethod(className, method);
  if (resolved === null) {
    return null;
  }
  return {
    className,
    method: resolved.method,
    types: resolved.types,
    address: resolved.implementation,
    hook: callbacks => hooks.hookNative(resolved.implementation, callbacks),
    trace: options => traceObjCMethod(resolved, hooks, options)
  };
}

/** Logs calls to one Objective-C method with arguments formatted from its type encoding. */
export function traceObjCMethod(
  resolved: ResolvedObjCMethod,
  hooks: BrowseHooks,
  options: ObjCTraceOptions = {}
): InvocationListener | null {
  const settings = resolveObjCTraceOptions(options);
  const label = objcMethodLabel(resolved.className, resolved.method);
  const shouldLog = createTraceLimiter(settings.maxPerSecond, label, hooks.logger);
  const enabled = Symbol("frida-kit-objc-trace-enabled");
  // +alloc/+new and copy results may be placeholders whose -description raises (class clusters).
  const returnsUninitialized = /^(alloc|new|copy|mutableCopy)/.test(resolved.selector);
  return hooks.hookNative(resolved.implementation, {
    onEnter(args) {
      const state = this as InvocationContext & Record<symbol, boolean>;
      state[enabled] = shouldLog();
      if (!state[enabled]) {
        return;
      }
      const metadata: Record<string, unknown> = {
        // Never describe self: -description on a half-initialized object can crash the target.
        self: describeSelf(args[0]),
        args: formatObjCArguments(args, resolved.types, settings.describe),
        thread: this.threadId
      };
      if (settings.backtrace) {
        try {
          metadata.backtrace = Thread.backtrace(this.context, Backtracer.ACCURATE)
            .slice(0, 8)
            .map(address => safeString(DebugSymbol.fromAddress(address)));
        } catch (error) {
          metadata.backtrace = [`<backtrace failed: ${safeString(error)}>`];
        }
      }
      hooks.logger.info(`-> ${label}`, metadata);
    },
    onLeave(retval) {
      const state = this as InvocationContext & Record<symbol, boolean>;
      if (state[enabled]) {
        hooks.logger.info(`<- ${label}`, {
          retval: formatObjCReturnValue(retval, resolved.types, settings.describe && !returnsUninitialized),
          thread: this.threadId
        });
      }
    }
  });
}

function describeSelf(self: NativePointer): string {
  if (self.isNull()) {
    return "nil";
  }
  try {
    return `<${new ObjC.Object(self).$className} ${self}>`;
  } catch {
    return safeString(self);
  }
}
