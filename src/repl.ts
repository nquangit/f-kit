import { createFileIoMonitorModule, type FileIoMonitorConfig } from "./analyze/file-io.js";
import { Java, withJava, type JavaClassWrapper, type JavaMethodHookHandle } from "./android/java.js";
import { monitorJniRegistrations, type JniRegistrationMonitor, type JniRegistrationMonitorOptions } from "./android/jni.js";
import { getIosAppInfo, listObjCClasses, listObjCMethods, type IosAppInfo } from "./ios/inspection.js";
import { ObjC, resolveObjCMethod, objcMethodLabel } from "./ios/objc.js";
import type { AgentContext } from "./core/agent.js";
import { colorize, styleText } from "./core/colors.js";
import { createLogger, getLoggerOptions } from "./core/logger.js";
import { serializeValue, type JsonValue } from "./core/serialization.js";
import type { ObjCTraceOptions } from "./repl-format.js";
import { attachNativeAddress } from "./native/hooks.js";
import { safeHexdump, safeReadUtf8 } from "./native/memory.js";
import {
  findJniFunctions,
  listNativeFunctions,
  listNativeModules,
  searchNativeFunctions,
  type NativeFunctionDetails,
  type NativeFunctionSearchOptions,
  type NativeFunctionSource,
  type NativeModuleDetails,
  type NativeModuleListOptions,
  type NativeModuleScope
} from "./native/inspection.js";
import {
  createJavaBrowser,
  createNativeBrowser,
  createObjCBrowser,
  traceNativeExport,
  traceObjCMethod,
  type BrowseHooks,
  type BrowseNode
} from "./repl-browse.js";

declare const console: {
  log(...values: unknown[]): void;
};

const replApiBrand = Symbol.for("cinna.frida-kit.repl-api");
const defaultGlobalNames = ["$fk", "$fridaKit", "$cinnaFridaKit", "__cinnaFridaKitRepl"];

export interface ReplApiInstallOptions {
  globalName?: string;
}

export interface ReplHelpEntry {
  command: string;
  description: string;
  example: string;
}

export interface JavaFieldDetails {
  declaringClass: string;
  name: string;
  type: string;
  value: unknown;
}

export interface FridaKitReplApi {
  readonly globalName: string;
  help(topic?: string): void;
  state(key?: string): JsonValue;
  /** Tab-completable tree: `$fk.mods.libc_so.open.trace()`. */
  readonly mods: BrowseNode;
  /** Tab-completable tree: `$fk.classes.java.io.File.exists.trace()`. */
  readonly classes: BrowseNode;
  /** Tab-completable tree: `$fk.objc.NSFileManager.fileExistsAtPath_.trace()` (iOS). */
  readonly objc: BrowseNode;
  /** Detach every native, Java and Objective-C hook installed from the REPL. */
  unhookAll(): number;
  native: {
    modules(scope?: NativeModuleScope, options?: Omit<NativeModuleListOptions, "scope">): NativeModuleDetails[];
    functions(
      moduleName: string,
      name?: string | RegExp,
      sources?: NativeFunctionSource[]
    ): NativeFunctionDetails[];
    search(name: string | RegExp, options?: NativeFunctionSearchOptions): NativeFunctionDetails[];
    hook(address: string | NativePointer, callbacks: InvocationListenerCallbacks): InvocationListener | null;
    detachAll(): number;
  };
  java: {
    instances(className: string, max?: number): JavaClassWrapper[];
    fields(obj: JavaClassWrapper): JavaFieldDetails[];
  };
  ios: {
    info(): IosAppInfo | null;
    classes(name?: string | RegExp, scope?: NativeModuleScope): string[];
    methods(className: string, name?: string | RegExp, inherited?: boolean): string[];
    hook(className: string, method: string, callbacks: InvocationListenerCallbacks): InvocationListener | null;
    trace(className: string, method: string | RegExp, options?: ObjCTraceOptions): number;
    instances(className: string, max?: number): ObjC.Object[];
  };
  mem: {
    dump(address: string | NativePointer, length?: number): string;
    str(address: string | NativePointer, max?: number): string | null;
  };
  jni: {
    exports(moduleName: string): NativeFunctionDetails[];
    watch(options?: JniRegistrationMonitorOptions): JniRegistrationMonitor;
    registrations(): ReturnType<JniRegistrationMonitor["getRegistrations"]>;
    stop(): boolean;
  };
  fileIo: {
    start(config?: Omit<FileIoMonitorConfig, "enabled">): JsonValue;
    status(): JsonValue;
    stop(): boolean;
  };
}

const helpEntries: ReplHelpEntry[] = [
  {
    command: "$fridaKit.help([topic])",
    description: "List REPL helpers, optionally filtered by a word such as native, JNI, or file.",
    example: "$fridaKit.help(\"jni\")"
  },
  {
    command: "$fridaKit.state([key])",
    description: "Read all agent state or one state value without changing the target.",
    example: "$fridaKit.state(\"analysisNativeModules\")"
  },
  {
    command: "$fridaKit.mods.<module>.<export>",
    description: "Tab-complete native exports. trace() accepts an arg count or { argCount, backtrace, maxPerSecond, threadId, hex }.",
    example: "$fridaKit.mods.libc_so.open.trace({ argCount: 2, backtrace: true })"
  },
  {
    command: "$fridaKit.classes.<package>.<Class>.<method>",
    description: "Tab-complete Java methods. trace() formats common values and accepts { backtrace, maxPerSecond }; $use returns Java.use(Class).",
    example: "$fridaKit.classes.java.io.File.exists.trace({ backtrace: true })"
  },
  {
    command: "$fridaKit.objc.<Class>.<method>",
    description: "Tab-complete Objective-C methods (iOS). `- foo:bar:` is foo_bar_, `+ foo` is $foo; trace() accepts { backtrace, maxPerSecond, describe }.",
    example: "$fridaKit.objc.NSFileManager.fileExistsAtPath_.trace()"
  },
  {
    command: "$fridaKit.unhookAll()",
    description: "Detach every native, Java and Objective-C hook installed from the REPL (mods, classes, objc, native.hook, ios).",
    example: "$fridaKit.unhookAll()"
  },
  {
    command: "$fridaKit.native.modules([scope], [options])",
    description: "List currently loaded native modules. Scope is app by default; use all for system libraries too.",
    example: "$fridaKit.native.modules(\"app\")"
  },
  {
    command: "$fridaKit.native.functions(module, [name], [sources])",
    description: "List exports or symbols in one module. Symbol enumeration is explicit and potentially expensive.",
    example: "$fridaKit.native.functions(\"libtarget.so\", /encrypt/i, [\"export\", \"symbol\"])"
  },
  {
    command: "$fridaKit.native.search(name, [options])",
    description: "Search functions across app modules by default.",
    example: "$fridaKit.native.search(/encrypt|decrypt/i, { maxResults: 100 })"
  },
  {
    command: "$fridaKit.native.hook(address, callbacks)",
    description: "Attach Interceptor callbacks to a resolved native address; automatically detached on agent stop.",
    example: "$fridaKit.native.hook(\"0x1234\", { onEnter(args) { console.log(args[0]); } })"
  },
  {
    command: "$fridaKit.native.detachAll()",
    description: "Detach every native hook installed through this REPL namespace.",
    example: "$fridaKit.native.detachAll()"
  },
  {
    command: "$fridaKit.java.instances(className, [max])",
    description: "Return up to max live Java wrappers from Java.choose (default 20).",
    example: "$fridaKit.java.instances(\"java.lang.String\", 10)"
  },
  {
    command: "$fridaKit.java.fields(obj)",
    description: "Read declared fields and values from an object and its superclasses through java.lang.Object.",
    example: "$fridaKit.java.fields($fridaKit.java.instances(\"com.example.Target\", 1)[0])"
  },
  {
    command: "$fridaKit.ios.info()",
    description: "Read bundle id, version, bundle/home paths and OS version of the iOS app.",
    example: "$fridaKit.ios.info()"
  },
  {
    command: "$fridaKit.ios.classes([name], [scope])",
    description: "List Objective-C classes; scope is app by default, all includes system frameworks.",
    example: "$fridaKit.ios.classes(/pinning|jailbreak/i)"
  },
  {
    command: "$fridaKit.ios.methods(className, [name], [inherited])",
    description: "List `- selector` / `+ selector` method names of one class (own methods unless inherited is true).",
    example: "$fridaKit.ios.methods(\"NSURLSession\", /task/i)"
  },
  {
    command: "$fridaKit.ios.hook(className, method, callbacks)",
    description: "Attach Interceptor callbacks to an Objective-C method; args[0] is self, args[2] the first argument.",
    example: "$fridaKit.ios.hook(\"NSFileManager\", \"- fileExistsAtPath:\", { onEnter(args) { console.log(new ObjC.Object(args[2])); } })"
  },
  {
    command: "$fridaKit.ios.trace(className, method, [options])",
    description: "Trace one method (`- sel:` / `+ sel` / bare selector) or every own method matching a RegExp; returns the hook count.",
    example: "$fridaKit.ios.trace(\"NSURLSession\", /^- dataTask/)"
  },
  {
    command: "$fridaKit.ios.instances(className, [max])",
    description: "Return up to max live instances from ObjC.chooseSync (default 20).",
    example: "$fridaKit.ios.instances(\"NSURLSession\", 5)"
  },
  {
    command: "$fridaKit.mem.dump(address, [length])",
    description: "Safely return a hexdump from a string or NativePointer address (default 128 bytes).",
    example: "$fridaKit.mem.dump(\"0x1234\", 32)"
  },
  {
    command: "$fridaKit.mem.str(address, [max])",
    description: "Safely read a UTF-8 string from a string or NativePointer address.",
    example: "$fridaKit.mem.str(\"0x1234\", 64)"
  },
  {
    command: "$fridaKit.jni.exports(module)",
    description: "Find static Java_* and JNI_OnLoad/JNI_OnUnload functions in a native module.",
    example: "$fridaKit.jni.exports(\"libtarget.so\")"
  },
  {
    command: "$fridaKit.jni.watch([options])",
    description: "Start the opt-in ART RegisterNatives monitor and return its handle.",
    example: "$fridaKit.jni.watch({ maxRegistrations: 500 })"
  },
  {
    command: "$fridaKit.jni.registrations()",
    description: "Return registrations captured by the active JNI monitor.",
    example: "$fridaKit.jni.registrations()"
  },
  {
    command: "$fridaKit.jni.stop()",
    description: "Stop the active JNI registration monitor.",
    example: "$fridaKit.jni.stop()"
  },
  {
    command: "$fridaKit.fileIo.start([config])",
    description: "Start Java/native file I/O tracing on demand. Content capture remains off unless requested.",
    example: "$fridaKit.fileIo.start({ includePaths: [\"/data/user/0/com.example/\"], native: true })"
  },
  {
    command: "$fridaKit.fileIo.status()",
    description: "Read current file I/O monitor counters and recent events.",
    example: "$fridaKit.fileIo.status()"
  },
  {
    command: "$fridaKit.fileIo.stop()",
    description: "Restore Java file hooks and detach native file listeners started from the REPL.",
    example: "$fridaKit.fileIo.stop()"
  }
];

/** Exposes one collision-guarded namespace for direct use from Frida's REPL. */
export function installReplApi(
  context: AgentContext,
  options: ReplApiInstallOptions = {}
): FridaKitReplApi {
  const logger = createLogger(`${context.config.name}:repl`);
  const nativeHooks = new Set<InvocationListener>();
  const javaHooks: JavaMethodHookHandle[] = [];
  let jniMonitor: JniRegistrationMonitor | null = null;
  let fileIoTeardown: (() => void) | null = null;
  let fileIoActive = false;
  let api!: FridaKitReplApi & { [replApiBrand]?: true };

  const detachNativeHooks = (): number => {
    const hooks = [...nativeHooks];
    nativeHooks.clear();
    for (const hook of hooks) {
      try {
        hook.detach();
      } catch {
        // A listener may already have been detached manually in the REPL.
      }
    }
    return hooks.length;
  };

  const detachJavaHooks = (): number => {
    const hooks = javaHooks.splice(0);
    if (hooks.length > 0) {
      withJava(() => {
        for (const hook of hooks.reverse()) {
          try {
            hook.detach();
          } catch {
            // Already restored manually from the REPL.
          }
        }
      }, { logger, now: true });
    }
    return hooks.length;
  };

  const hookNative = (address: NativePointer, callbacks: InvocationListenerCallbacks): InvocationListener | null => {
    const listener = attachNativeAddress(address, callbacks, { logger, label: "REPL" });
    if (listener !== null) {
      nativeHooks.add(listener);
    }
    return listener;
  };
  const browseHooks: BrowseHooks = {
    hookNative,
    trackJava: handle => javaHooks.push(handle),
    logger
  };

  const stopJni = (): boolean => {
    if (jniMonitor === null) {
      return false;
    }
    const monitor = jniMonitor;
    jniMonitor = null;
    monitor.detach();
    return true;
  };

  const stopFileIo = (): boolean => {
    if (!fileIoActive || fileIoTeardown === null) {
      return false;
    }
    fileIoActive = false;
    const teardown = fileIoTeardown;
    fileIoTeardown = null;
    teardown();
    return true;
  };

  const globalName = selectGlobalName(options.globalName);
  api = {
    globalName,
    help(topic) {
      const query = topic?.trim().toLowerCase() ?? "";
      const entries = helpEntries
        .filter(entry => query.length === 0
          || entry.command.toLowerCase().includes(query)
          || entry.description.toLowerCase().includes(query))
        .map(entry => ({
          ...entry,
          command: entry.command.replaceAll("$fridaKit", globalName),
          example: entry.example.replaceAll("$fridaKit", globalName)
        }));
      printHelp(entries, globalName, query);
    },
    state(key) {
      return key === undefined
        ? context.getState()
        : serializeValue(context.state.values[key] ?? null);
    },
    mods: createNativeBrowser(browseHooks),
    classes: createJavaBrowser(browseHooks),
    objc: createObjCBrowser(browseHooks),
    unhookAll() {
      return detachNativeHooks() + detachJavaHooks();
    },
    native: {
      modules(scope = "app", moduleOptions = {}) {
        return listNativeModules({ ...moduleOptions, scope });
      },
      functions(moduleName, name, sources = ["export"]) {
        return listNativeFunctions(moduleName, { name, sources });
      },
      search(name, searchOptions = {}) {
        return searchNativeFunctions(name, searchOptions);
      },
      hook(address, callbacks) {
        return hookNative(typeof address === "string" ? ptr(address) : address, callbacks);
      },
      detachAll: detachNativeHooks
    },
    java: {
      instances(className, max = 20) {
        const limit = nonNegativeInteger(max, "max");
        const found: JavaClassWrapper[] = [];
        if (limit === 0) {
          return found;
        }
        withJava(() => {
          Java.choose(className, {
            onMatch(instance) {
              found.push(instance as unknown as JavaClassWrapper);
              return found.length >= limit ? "stop" : undefined;
            },
            onComplete() {
              // Results are collected synchronously by Java.choose.
            }
          });
        }, { logger, now: true });
        return found;
      },
      fields(obj) {
        const fields: JavaFieldDetails[] = [];
        withJava(() => {
          let klass: JavaReflectClass | null = (obj as JavaObjectWithClass).getClass();
          while (klass !== null) {
            const declaringClass = String(klass.getName());
            for (const field of klass.getDeclaredFields()) {
              const name = String(field.getName());
              const type = String(field.getType().getName());
              let value: unknown;
              try {
                field.setAccessible(true);
                value = field.get(obj);
              } catch (error) {
                value = `<unavailable: ${safeErrorMessage(error)}>`;
              }
              fields.push({ declaringClass, name, type, value });
            }
            if (declaringClass === "java.lang.Object") {
              break;
            }
            klass = klass.getSuperclass();
          }
        }, { logger, now: true });
        return fields;
      }
    },
    ios: {
      info() {
        return getIosAppInfo(logger);
      },
      classes(name, scope = "app") {
        return listObjCClasses({ name, scope });
      },
      methods(className, name, inherited = false) {
        return listObjCMethods(className, { name, inherited });
      },
      hook(className, method, callbacks) {
        const resolved = requireObjCMethod(className, method);
        return hookNative(resolved.implementation, callbacks);
      },
      trace(className, method, traceOptions = {}) {
        const targets = typeof method === "string"
          ? [method]
          : listObjCMethods(className, { name: method });
        let traced = 0;
        for (const target of targets) {
          if (traceObjCMethod(requireObjCMethod(className, target), browseHooks, traceOptions) !== null) {
            traced += 1;
          }
        }
        return traced;
      },
      instances(className, max = 20) {
        const limit = nonNegativeInteger(max, "max");
        if (limit === 0 || !ObjC.available) {
          return [];
        }
        const klass = ObjC.classes[className];
        if (klass === undefined) {
          throw new Error(`Objective-C class not loaded: ${className}`);
        }
        return ObjC.chooseSync(klass).slice(0, limit);
      }
    },
    mem: {
      dump(address, length = 128) {
        const pointer = typeof address === "string" ? ptr(address) : address;
        return safeHexdump(pointer, positiveInteger(length, "length"), { ansi: false }, logger) ?? "<unreadable>";
      },
      str(address, max) {
        const pointer = typeof address === "string" ? ptr(address) : address;
        return safeReadUtf8(pointer, max === undefined ? undefined : positiveInteger(max, "max"), logger);
      }
    },
    jni: {
      exports(moduleName) {
        return findJniFunctions(moduleName);
      },
      watch(watchOptions = {}) {
        if (jniMonitor !== null) {
          throw new Error("JNI monitor is already active; call jni.stop() first");
        }
        jniMonitor = monitorJniRegistrations({ logger, ...watchOptions });
        return jniMonitor;
      },
      registrations() {
        return jniMonitor?.getRegistrations() ?? [];
      },
      stop: stopJni
    },
    fileIo: {
      start(config = {}) {
        const currentState = context.state.values.fileIoMonitor as { status?: unknown } | undefined;
        if (fileIoActive || currentState?.status === "active") {
          throw new Error(
            fileIoActive
              ? "File I/O monitor is already active; call fileIo.stop() first"
              : "File I/O monitor is already active through agent configuration"
          );
        }
        const module = createFileIoMonitorModule({ ...config, enabled: true });
        const teardown = module.setup({ ...context, logger });
        fileIoTeardown = typeof teardown === "function" ? teardown : () => undefined;
        fileIoActive = true;
        return serializeValue(context.state.values.fileIoMonitor ?? null);
      },
      status() {
        return serializeValue(context.state.values.fileIoMonitor ?? null);
      },
      stop: stopFileIo
    }
  };

  Object.defineProperty(api, replApiBrand, { value: true });
  Object.defineProperty(globalThis, globalName, {
    value: api,
    configurable: true,
    enumerable: true,
    writable: false
  });

  shareBridgeWithRepl("Java", Java);
  shareBridgeWithRepl("ObjC", ObjC);
  registerQuickCommands(api, browseHooks);

  context.addTeardown(() => {
    stopFileIo();
    stopJni();
    detachNativeHooks();
    detachJavaHooks();
  });

  logger.info("Frida REPL helpers ready", {
    globalName,
    help: `${globalName}.help()`
  });
  return api;
}

interface FridaReplQuickCommands {
  registerQuickCommand(name: string, spec: { minArity: number; onInvoke: (...args: string[]) => unknown }): void;
}

/**
 * Shell-style commands for frida-tools' REPL: `.trace libc.so open` (no quotes or parentheses).
 * The REPL splits the line with shlex and calls the registered handler; outside the REPL `REPL` is absent.
 */
function registerQuickCommands(api: FridaKitReplApi, hooks: BrowseHooks): void {
  const repl = (globalThis as { REPL?: Partial<FridaReplQuickCommands> }).REPL;
  if (typeof repl?.registerQuickCommand !== "function") {
    return;
  }
  const register = (name: string, minArity: number, onInvoke: (...args: string[]) => unknown) =>
    repl.registerQuickCommand!(name, { minArity, onInvoke });
  const matches = (value: string, filter?: string) =>
    filter === undefined || value.toLowerCase().includes(filter.toLowerCase());

  register("fk", 0, (topic?: string) => {
    api.help(topic);
    console.log("\nQuick commands: .mods [filter] | .exports <module> [filter] | .trace <module> <export> [argCount]"
      + " | .dump <address> [length] | .classes <filter> | .jtrace <class> <method> | .otrace <class> <method> | .unhook");
    return undefined;
  });
  register("mods", 0, (filter?: string) =>
    Process.enumerateModules().filter(module => matches(module.name, filter)).map(module => module.name));
  register("exports", 1, (moduleName: string, filter?: string) =>
    api.native.functions(moduleName).filter(item => matches(item.name, filter)).map(item => `${item.name} ${item.address}`));
  register("trace", 2, (moduleName: string, exportName: string, argCount?: string) => {
    const address = Process.getModuleByName(moduleName).getExportByName(exportName);
    const label = `${moduleName}!${exportName}`;
    const options = argCount === undefined ? {} : { argCount: quickInteger(argCount, "argCount", true) };
    const listener = traceNativeExport(moduleName, exportName, address, hooks, options);
    return listener === null ? "hook failed" : `tracing ${label}`;
  });
  register("dump", 1, (address: string, length?: string) =>
    api.mem.dump(address, length === undefined ? 128 : quickInteger(length, "length", false)));
  register("classes", 1, (filter: string) => {
    if (ObjC.available && !Java.available) {
      return listObjCClasses({ scope: "all", name: filter, maxResults: 500 });
    }
    const found: string[] = [];
    withJava(() => {
      for (const className of Java.enumerateLoadedClassesSync()) {
        if (matches(className, filter)) {
          found.push(className);
        }
      }
    }, { logger: hooks.logger, now: true });
    return found.sort().slice(0, 500);
  });
  register("jtrace", 2, (className: string, method: string) => {
    let traced = 0;
    withJava(() => {
      // Reuse the browse tree so `.jtrace` and `$fk.classes...trace()` share one code path.
      let node: unknown = api.classes;
      for (const segment of className.split(".")) {
        node = (node as Record<string, unknown> | undefined)?.[segment];
      }
      const methodNode = (node as Record<string, { trace?: () => number }> | undefined)?.[method];
      if (typeof methodNode?.trace !== "function") {
        throw new Error(`${className}.${method} not found among loaded classes`);
      }
      traced = methodNode.trace();
    }, { logger: hooks.logger, now: true });
    return `${traced} overload(s) of ${className}.${method} traced`;
  });
  register("otrace", 2, (className: string, method: string) => {
    const traced = api.ios.trace(className, method);
    return `${traced} method(s) of ${className} traced`;
  });
  register("unhook", 0, () => `${api.unhookAll()} hook(s) removed`);
}

/**
 * Frida's REPL defines lazy `Java`/`ObjC` getters that load a second copy of each bridge. Pointing them at
 * the kit's instances keeps one bridge, so `Java.use()`/`ObjC.classes` typed in the REPL and kit hooks
 * see each other.
 */
function shareBridgeWithRepl(name: "Java" | "ObjC", bridge: unknown): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  if (descriptor === undefined || (descriptor.get !== undefined && descriptor.configurable === true)) {
    Object.defineProperty(globalThis, name, { value: bridge, configurable: true, enumerable: true, writable: true });
  }
}

function requireObjCMethod(className: string, method: string) {
  if (!ObjC.available) {
    throw new Error("Objective-C runtime is not available in this process");
  }
  const resolved = resolveObjCMethod(className, method);
  if (resolved === null) {
    throw new Error(`Objective-C method not found: ${objcMethodLabel(className, method)}`);
  }
  return resolved;
}

function selectGlobalName(preferred: string | undefined): string {
  const candidates = preferred === undefined
    ? defaultGlobalNames
    : [preferred, ...defaultGlobalNames.filter(name => name !== preferred)];

  for (let suffix = 2; suffix <= 100; suffix += 1) {
    candidates.push(`__cinnaFridaKitRepl${suffix}`);
  }

  for (const name of candidates) {
    if (!isSafeIdentifier(name)) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    if (descriptor === undefined || isOwnedReplApi(descriptor.value)) {
      return name;
    }
  }

  throw new Error("Unable to find a free global name for the Frida Kit REPL API");
}

function isOwnedReplApi(value: unknown): boolean {
  return typeof value === "object"
    && value !== null
    && (value as { [replApiBrand]?: boolean })[replApiBrand] === true;
}

function isSafeIdentifier(value: string): boolean {
  return /^[$A-Z_a-z][$\w]*$/.test(value);
}

function printHelp(entries: ReplHelpEntry[], globalName: string, query: string): void {
  const colorEnabled = getLoggerOptions().color;
  const title = query.length === 0
    ? `${globalName} - Frida Kit REPL`
    : `${globalName} - results for \"${query}\"`;
  const lines = [
    colorize(title, "magenta", colorEnabled, ["bold"]),
    styleText("-".repeat(title.length), ["dim"], colorEnabled)
  ];

  let previousGroup = "";
  for (const entry of entries) {
    const group = helpGroup(entry.command);
    if (group !== previousGroup) {
      lines.push("", colorize(group, "yellow", colorEnabled, ["bold"]));
      previousGroup = group;
    }
    lines.push(
      `  ${colorize(entry.command, "cyan", colorEnabled, ["bold"])}`,
      `    ${styleText(entry.description, ["dim"], colorEnabled)}`,
      `    ${colorize("example", "green", colorEnabled)}  ${colorize(entry.example, "white", colorEnabled)}`
    );
  }
  if (entries.length === 0) {
    lines.push(
      "",
      colorize(`No helper matched \"${query}\".`, "red", colorEnabled, ["bold"]),
      `Run ${colorize(`${globalName}.help()`, "cyan", colorEnabled)} to list everything.`
    );
  }
  console.log(lines.join("\n"));
}

function helpGroup(command: string): string {
  if (command.includes(".native.")) {
    return "Native";
  }
  if (command.includes(".jni.")) {
    return "JNI";
  }
  if (command.includes(".fileIo.")) {
    return "File I/O";
  }
  if (command.includes(".java.")) {
    return "Java";
  }
  if (command.includes(".ios.")) {
    return "iOS";
  }
  if (command.includes(".mem.")) {
    return "Memory";
  }
  if (command.includes(".mods.") || command.includes(".classes.") || command.includes(".objc.")
    || command.includes(".unhookAll")) {
    return "Browse (tab completion)";
  }
  return "General";
}

interface JavaObjectWithClass extends JavaClassWrapper {
  getClass(): JavaReflectClass;
}

interface JavaReflectClass {
  getName(): unknown;
  getDeclaredFields(): JavaReflectField[];
  getSuperclass(): JavaReflectClass | null;
}

interface JavaReflectField {
  getName(): unknown;
  getType(): { getName(): unknown };
  setAccessible(accessible: boolean): void;
  get(obj: unknown): unknown;
}

function quickInteger(value: string, name: string, allowZero: boolean): number {
  if (!/^\d+$/.test(value)) {
    throw new RangeError(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer`);
  }
  return allowZero ? nonNegativeInteger(Number(value), name) : positiveInteger(Number(value), name);
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function safeErrorMessage(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "unknown error";
  }
}
