import type { AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { attachExport } from "../native/hooks.js";
import {
  Java,
  installJavaMethodHook,
  withJava,
  type JavaMethodHookHandle
} from "./java.js";

// Adapted into lifecycle-managed modules from the root-bypass script by
// Daniele Linguaglossa, later edited by Simone Quatrini.

export interface AndroidRootBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  javaHooks?: boolean;
  /** Enable high-frequency String.contains and BufferedReader.readLine hooks; defaults to false. */
  hotJavaHooks?: boolean;
  nativeHooks?: boolean;
  packages?: string[];
  binaries?: string[];
  properties?: Record<string, string>;
  replacementPackage?: string;
  replacementCommand?: string;
}

type JavaObject = Record<string, unknown>;

interface JavaOverload {
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaDispatcher {
  overload(...types: string[]): JavaOverload;
}

const defaultPackages = [
  "com.noshufou.android.su", "com.noshufou.android.su.elite", "eu.chainfire.supersu",
  "com.koushikdutta.superuser", "com.thirdparty.superuser", "com.yellowes.su",
  "com.koushikdutta.rommanager", "com.koushikdutta.rommanager.license", "com.dimonvideo.luckypatcher",
  "com.chelpus.lackypatch", "com.ramdroid.appquarantine", "com.ramdroid.appquarantinepro",
  "com.topjohnwu.magisk", "com.devadvance.rootcloak", "com.devadvance.rootcloakplus",
  "de.robv.android.xposed.installer", "com.saurik.substrate", "com.zachspong.temprootremovejb",
  "com.amphoras.hidemyroot", "com.amphoras.hidemyrootadfree", "com.formyhm.hiderootPremium",
  "com.formyhm.hideroot", "me.phh.superuser", "eu.chainfire.supersu.pro", "com.kingouser.com"
];

const defaultBinaries = ["su", "busybox", "supersu", "Superuser.apk", "KingoUser.apk", "SuperSu.apk", "magisk"];

const defaultProperties: Record<string, string> = {
  "ro.build.selinux": "1",
  "ro.debuggable": "0",
  "service.adb.root": "0",
  "ro.secure": "1"
};

export function createAndroidRootBypassModule(config: AndroidRootBypassConfig = {}): AgentModule {
  return {
    name: "android-root-bypass",
    enabled: config.enabled ?? true,
    setup(context) {
      const packages = new Set(config.packages ?? defaultPackages);
      const binaries = new Set(config.binaries ?? defaultBinaries);
      const properties = { ...defaultProperties, ...config.properties };
      const replacementPackage = config.replacementPackage ?? "org.cinna.frida.missing";
      const replacementCommand = config.replacementCommand ?? "grep";
      const javaHooks: JavaMethodHookHandle[] = [];
      const javaRestores: Array<() => void> = [];
      const nativeHooks: InvocationListener[] = [];
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }
        withJava(() => {
          if (stopped || !(config.javaHooks ?? true)) {
            return;
          }
          installJavaHooks({
            packages,
            binaries,
            properties,
            replacementPackage,
            replacementCommand,
            hotJavaHooks: config.hotJavaHooks ?? false,
            hooks: javaHooks,
            restores: javaRestores,
            logger: context.logger
          });
          context.setState("androidRootBypass", {
            enabled: true,
            javaHooks: javaHooks.length,
            nativeHooks: nativeHooks.length
          });
        }, { logger: context.logger });

        if (config.nativeHooks ?? true) {
          installNativeHooks(binaries, replacementCommand, nativeHooks, context.logger);
        }
        context.setState("androidRootBypass", {
          enabled: true,
          javaHooks: javaHooks.length,
          nativeHooks: nativeHooks.length
        });
      }, Math.max(0, config.delayMs ?? 0));

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        for (const listener of nativeHooks.splice(0).reverse()) {
          try {
            listener.detach();
          } catch (error) {
            context.logger.error("failed to detach native root-bypass hook", serializeError(error));
          }
        }
        withJava(() => {
          while (javaHooks.length > 0) {
            try {
              javaHooks.pop()?.detach();
            } catch (error) {
              context.logger.error("failed to detach Java root-bypass hook", serializeError(error));
            }
          }
          while (javaRestores.length > 0) {
            try {
              javaRestores.pop()?.();
            } catch (error) {
              context.logger.error("failed to restore Java root-bypass value", serializeError(error));
            }
          }
          context.setState("androidRootBypass", {
            enabled: true,
            javaHooks: 0,
            nativeHooks: 0
          });
        }, { logger: context.logger, now: true });
      };
    }
  };
}

interface InstallJavaOptions {
  packages: Set<string>;
  binaries: Set<string>;
  properties: Record<string, string>;
  replacementPackage: string;
  replacementCommand: string;
  hotJavaHooks: boolean;
  hooks: JavaMethodHookHandle[];
  restores: Array<() => void>;
  logger: Logger;
}

function installJavaHooks(options: InstallJavaOptions): void {
  try {
    const tagsField = useClass("android.os.Build").TAGS as { value: unknown } | undefined;
    if (tagsField !== undefined) {
      const originalTags = tagsField.value;
      const tags = String(originalTags ?? "");
      if (tags.includes("test-keys")) {
        tagsField.value = tags.replace(/test-keys/g, "release-keys");
        options.restores.push(() => {
          tagsField.value = originalTags;
        });
        options.logger.info("hiding test-keys build tag");
      }
    }
  } catch (error) {
    options.logger.debug("optional root-bypass target unavailable", {
      target: "android.os.Build.TAGS",
      error: serializeError(error)
    });
  }

  installCallingHook(
    "android.app.ApplicationPackageManager",
    "getPackageInfo",
    ["java.lang.String", "int"],
    options.hooks,
    options.logger,
    (target, thisArg, args) => {
      const packageName = String(args[0]);
      if (options.packages.has(packageName)) {
        options.logger.info("hiding root package", { packageName });
        args[0] = options.replacementPackage;
      }
      return target.call(thisArg, ...args);
    }
  );

  installCallingHook("java.io.File", "exists", [], options.hooks, options.logger, (target, thisArg, args) => {
    const name = String(invoke(asJavaObject(thisArg), "getName"));
    if (options.binaries.has(name)) {
      options.logger.info("hiding root binary", { name });
      return false;
    }
    return target.call(thisArg, ...args);
  });

  const execSignatures = [
    ["java.lang.String"],
    ["[Ljava.lang.String;"],
    ["java.lang.String", "[Ljava.lang.String;"],
    ["[Ljava.lang.String;", "[Ljava.lang.String;"],
    ["java.lang.String", "[Ljava.lang.String;", "java.io.File"],
    ["[Ljava.lang.String;", "[Ljava.lang.String;", "java.io.File"]
  ];
  for (const signature of execSignatures) {
    installCallingHook("java.lang.Runtime", "exec", signature, options.hooks, options.logger, (target, thisArg, args) => {
      const command = commandToString(args[0]);
      const replacement = rootCommandReplacement(command, options.binaries, options.replacementCommand);
      if (replacement !== null) {
        options.logger.info("replacing root-related Runtime.exec command", { command, replacement });
        args[0] = signature[0] === "[Ljava.lang.String;"
          ? Java.array("java.lang.String", [replacement])
          : replacement;
      }
      return target.call(thisArg, ...args);
    });
  }

  if (options.hotJavaHooks) {
    installCallingHook("java.lang.String", "contains", ["java.lang.CharSequence"], options.hooks, options.logger, (target, thisArg, args) => {
      if (String(args[0]) === "test-keys") {
        options.logger.info("hiding test-keys build tag");
        return false;
      }
      return target.call(thisArg, ...args);
    });
  }

  installCallingHook("android.os.SystemProperties", "get", ["java.lang.String"], options.hooks, options.logger, (target, thisArg, args) => {
    const key = String(args[0]);
    const replacement = options.properties[key];
    if (replacement !== undefined) {
      options.logger.info("overriding root-related system property", { key, replacement });
      return replacement;
    }
    return target.call(thisArg, ...args);
  });

  if (options.hotJavaHooks) {
    installCallingHook("java.io.BufferedReader", "readLine", ["boolean"], options.hooks, options.logger, (target, thisArg, args) => {
      const line = target.call(thisArg, ...args);
      if (line === null || line === undefined) {
        return line;
      }
      const text = String(line);
      return text.includes("ro.build.tags=test-keys")
        ? text.replace("ro.build.tags=test-keys", "ro.build.tags=release-keys")
        : line;
    });
  }

  installCallingHook("java.lang.ProcessBuilder", "start", [], options.hooks, options.logger, (target, thisArg, args) => {
    const processBuilder = asJavaObject(thisArg);
    const command = invoke(processBuilder, "command");
    const commandString = commandToString(command);
    const replacement = rootCommandReplacement(commandString, options.binaries, options.replacementCommand);
    if (replacement !== null) {
      options.logger.info("replacing root-related ProcessBuilder command", { command: commandString, replacement });
      const commandDispatcher = processBuilder.command as JavaDispatcher;
      commandDispatcher.overload("[Ljava.lang.String;").call(
        thisArg,
        Java.array("java.lang.String", [replacement])
      );
    }
    return target.call(thisArg, ...args);
  });
}

type CallingHook = (
  target: JavaOverload,
  thisArg: unknown,
  args: unknown[]
) => unknown;

function installCallingHook(
  className: string,
  methodName: string,
  signature: string[],
  hooks: JavaMethodHookHandle[],
  logger: Logger,
  callback: CallingHook
): void {
  try {
    const dispatcher = useClass(className)[methodName] as JavaDispatcher | undefined;
    if (dispatcher === undefined || typeof dispatcher.overload !== "function") {
      return;
    }
    const target = dispatcher.overload(...signature);
    const hook = installJavaMethodHook({
      className,
      methodName,
      overload: signature,
      logger,
      implementation(this: unknown, ...args: unknown[]) {
        return callback(target, this, args);
      }
    });
    if (hook !== null) {
      hooks.push(hook);
    }
  } catch (error) {
    logger.debug("optional root-bypass target unavailable", {
      target: `${className}.${methodName}`,
      error: serializeError(error)
    });
  }
}

function installNativeHooks(
  binaries: Set<string>,
  replacementCommand: string,
  hooks: InvocationListener[],
  logger: Logger
): void {
  const fopen = attachExport("libc.so", "fopen", {
    onEnter(args) {
      const path = args[0].readCString();
      if (path !== null && binaries.has(baseName(path))) {
        logger.info("hiding native root file", { path });
        const replacement = Memory.allocUtf8String("/system/nonexisting");
        (this as InvocationContext & { replacement?: NativePointer }).replacement = replacement;
        args[0] = replacement;
      }
    }
  }, { logger });
  if (fopen !== null) {
    hooks.push(fopen);
  }

  const system = attachExport("libc.so", "system", {
    onEnter(args) {
      const command = args[0].readCString();
      const replacementText = command === null ? null : rootCommandReplacement(command, binaries, replacementCommand);
      if (replacementText !== null) {
        logger.info("replacing native root-related command", { command, replacement: replacementText });
        const replacement = Memory.allocUtf8String(replacementText);
        (this as InvocationContext & { replacement?: NativePointer }).replacement = replacement;
        args[0] = replacement;
      }
    }
  }, { logger });
  if (system !== null) {
    hooks.push(system);
  }
}

// Must not exist: `exec("su")` has to throw like on a clean device, not start a process.
const missingExecutable = "/system/bin/.cinna-missing";

function rootCommandReplacement(command: string, binaries: Set<string>, replacementCommand: string): string | null {
  const normalized = command.trim();
  const parts = normalized.split(/\s+/);
  const executable = baseName(parts[0] ?? "");
  if (binaries.has(executable)
    || (executable === "which" && parts.slice(1).some(part => binaries.has(baseName(part))))) {
    return missingExecutable;
  }
  // Only exact probe forms: `sh -c ...` or `getprop ro.product.model` from SDKs must keep working.
  if (normalized === "sh" || normalized === "id" || normalized === "mount" || normalized === "getprop"
    || /^getprop\s+ro\.(build\.(tags|type)|debuggable|secure)\b/.test(normalized)
    || normalized.includes("build.prop")) {
    return replacementCommand;
  }
  return null;
}

function commandToString(command: unknown): string {
  if (typeof command === "string") {
    return command;
  }
  if (command !== null && typeof command === "object") {
    const value = command as {
      length?: number;
      [key: number]: unknown;
      size?: () => number;
      get?: (index: number) => unknown;
      toString?: () => string;
    };
    if (typeof value.length === "number") {
      return Array.from({ length: value.length }, (_, index) => String(value[index])).join(" ");
    }
    if (typeof value.size === "function" && typeof value.get === "function") {
      return Array.from({ length: value.size() }, (_, index) => String(value.get?.(index))).join(" ");
    }
    return value.toString?.() ?? "";
  }
  return String(command ?? "");
}

function baseName(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function useClass(className: string): JavaObject {
  return Java.use(className) as unknown as JavaObject;
}

function asJavaObject(value: unknown): JavaObject {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) {
    throw new Error("expected a Java object");
  }
  return value as JavaObject;
}

function invoke(target: JavaObject, methodName: string, ...args: unknown[]): unknown {
  const method = target[methodName];
  if (typeof method !== "function") {
    throw new Error(`Java method unavailable: ${methodName}`);
  }
  return method.apply(target, args);
}
