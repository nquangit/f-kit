import { Java, installJavaMethodHook, type JavaMethodHookHandle, type JavaMethodImplementation } from "./android/java.js";
import type { Logger } from "./core/logger.js";
import { serializeError, type JsonValue } from "./core/serialization.js";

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
  trace(argCount?: number): InvocationListener | null;
}

export interface JavaMethodNode {
  className: string;
  method: string;
  overloads: string[][];
  hook(implementation: JavaMethodImplementation, overload?: string[]): number;
  trace(): number;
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
    trace(argCount = 4) {
      const label = `${moduleName}!${name}`;
      return hooks.hookNative(address, {
        onEnter(args) {
          const values: string[] = [];
          for (let index = 0; index < argCount; index += 1) {
            values.push(args[index].toString());
          }
          hooks.logger.info(`-> ${label}`, { args: values, thread: this.threadId });
        },
        onLeave(retval) {
          hooks.logger.info(`<- ${label}`, { retval: retval.toString(), thread: this.threadId });
        }
      });
    }
  };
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
    trace: () => install((overload, types) => function (this: unknown, ...args: unknown[]) {
      const label = `${className}.${method}(${types.join(", ")})`;
      hooks.logger.info(`-> ${label}`, { args: args.map(safeString) });
      // Calling the overload from inside its own replacement reaches the original implementation.
      const result = overload.call(this, ...args);
      hooks.logger.info(`<- ${label}`, { result: safeString(result) });
      return result;
    })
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
