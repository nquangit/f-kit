import { createFileIoMonitorModule, type FileIoMonitorConfig } from "./analyze/file-io.js";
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
        const pointer = typeof address === "string" ? ptr(address) : address;
        const listener = attachNativeAddress(pointer, callbacks, {
          logger,
          label: "REPL"
        });
        if (listener !== null) {
          nativeHooks.add(listener);
        }
        return listener;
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

  context.addTeardown(() => {
    stopFileIo();
    stopJni();
    detachNativeHooks();
  });

  logger.info("Frida REPL helpers ready", {
    globalName,
    help: `${globalName}.help()`
  });
  return api;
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
  return "General";
}
