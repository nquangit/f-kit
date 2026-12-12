import { createFileIoMonitorModule, type FileIoMonitorConfig } from "./analyze/file-io.js";
import { Java, withJava, type JavaMethodHookHandle } from "./android/java.js";
import { monitorJniRegistrations, type JniRegistrationMonitor, type JniRegistrationMonitorOptions } from "./android/jni.js";
import type { AgentContext } from "./core/agent.js";
import { colorize, styleText } from "./core/colors.js";
import { createLogger, getLoggerOptions } from "./core/logger.js";
import { serializeValue, type JsonValue } from "./core/serialization.js";
import { attachNativeAddress } from "./native/hooks.js";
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
import { createJavaBrowser, createNativeBrowser, type BrowseHooks, type BrowseNode } from "./repl-browse.js";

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

export interface FridaKitReplApi {
  readonly globalName: string;
  help(topic?: string): void;
  state(key?: string): JsonValue;
  /** Tab-completable tree: `$fk.mods.libc_so.open.trace()`. */
  readonly mods: BrowseNode;
  /** Tab-completable tree: `$fk.classes.java.io.File.exists.trace()`. */
  readonly classes: BrowseNode;
  /** Detach every native and Java hook installed from the REPL. */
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
    description: "Tab-complete loaded modules and their exported functions (dots and dashes become _). Each export has .address, .hook(callbacks), .trace([argCount]).",
    example: "$fridaKit.mods.libc_so.open.trace(2)"
  },
  {
    command: "$fridaKit.classes.<package>.<Class>.<method>",
    description: "Tab-complete loaded Java classes and their methods. Each method has .overloads, .hook(fn, [types]), .trace(); $use returns Java.use(Class).",
    example: "$fridaKit.classes.java.io.File.exists.trace()"
  },
  {
    command: "$fridaKit.unhookAll()",
    description: "Detach every native and Java hook installed from the REPL (mods, classes, native.hook).",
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

  shareJavaBridgeWithRepl();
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
      + " | .classes <filter> | .jtrace <class> <method> | .unhook");
    return undefined;
  });
  register("mods", 0, (filter?: string) =>
    Process.enumerateModules().filter(module => matches(module.name, filter)).map(module => module.name));
  register("exports", 1, (moduleName: string, filter?: string) =>
    api.native.functions(moduleName).filter(item => matches(item.name, filter)).map(item => `${item.name} ${item.address}`));
  register("trace", 2, (moduleName: string, exportName: string, argCount?: string) => {
    const address = Process.getModuleByName(moduleName).getExportByName(exportName);
    const label = `${moduleName}!${exportName}`;
    const count = argCount === undefined ? 4 : Number.parseInt(argCount, 10);
    const listener = hooks.hookNative(address, {
      onEnter(args) {
        const values: string[] = [];
        for (let index = 0; index < count; index += 1) {
          values.push(args[index].toString());
        }
        hooks.logger.info(`-> ${label}`, { args: values, thread: this.threadId });
      },
      onLeave(retval) {
        hooks.logger.info(`<- ${label}`, { retval: retval.toString(), thread: this.threadId });
      }
    });
    return listener === null ? "hook failed" : `tracing ${label}`;
  });
  register("classes", 1, (filter: string) => {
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
  register("unhook", 0, () => `${api.unhookAll()} hook(s) removed`);
}

/**
 * Frida's REPL defines a lazy `Java` getter that loads a second copy of the bridge. Pointing it at the
 * kit's instance keeps one bridge, so `Java.use()` typed in the REPL and kit hooks see each other.
 */
function shareJavaBridgeWithRepl(): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Java");
  if (descriptor === undefined || (descriptor.get !== undefined && descriptor.configurable === true)) {
    Object.defineProperty(globalThis, "Java", { value: Java, configurable: true, enumerable: true, writable: true });
  }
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
  if (command.includes(".mods.") || command.includes(".classes.") || command.includes(".unhookAll")) {
    return "Browse (tab completion)";
  }
  return "General";
}
