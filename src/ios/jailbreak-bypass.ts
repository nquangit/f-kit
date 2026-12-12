import type { AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { attachExport } from "../native/hooks.js";
import { findExport } from "../native/modules.js";
import { ObjC, hookObjCMethod, readObjCString } from "./objc.js";

export interface IosJailbreakBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  /** access, stat, lstat, fopen, opendir, getenv. */
  nativeHooks?: boolean;
  /** Also hook open(); it runs on every file access, so it is off by default. */
  hotNativeHooks?: boolean;
  /** Make fork() fail like it does inside the iOS sandbox. Replaces fork until teardown. */
  forkHook?: boolean;
  /** Rename jailbreak/instrumentation images returned by _dyld_get_image_name. */
  dyldHooks?: boolean;
  /** NSFileManager existence checks, UIApplication canOpenURL:, NSString writes outside the sandbox. */
  objcHooks?: boolean;
  /** Replaces the default path list. A path also hides everything below it. */
  paths?: string[];
  /** Replaces the default URL scheme list (without "://"). */
  urlSchemes?: string[];
  /** Replaces the default case-insensitive substrings of dyld image paths to hide. */
  imagePatterns?: string[];
  /** Replaces the default environment variable names that getenv reports as unset. */
  environmentVariables?: string[];
}

export const defaultIosJailbreakPaths: readonly string[] = [
  "/Applications/Cydia.app", "/Applications/Sileo.app", "/Applications/Zebra.app", "/Applications/Installer.app",
  "/Applications/blackra1n.app", "/Applications/FakeCarrier.app", "/Applications/Icy.app",
  "/Applications/IntelliScreen.app", "/Applications/MxTube.app", "/Applications/RockApp.app",
  "/Applications/SBSettings.app", "/Applications/WinterBoard.app", "/Applications/Filza.app",
  "/Library/MobileSubstrate", "/Library/PreferenceBundles/LibertyPref.bundle",
  "/Library/PreferenceLoader", "/Library/Frameworks/CydiaSubstrate.framework",
  "/System/Library/LaunchDaemons/com.saurik.Cydia.Startup.plist",
  "/System/Library/LaunchDaemons/com.ikey.bbot.plist",
  "/bin/bash", "/bin/sh", "/usr/sbin/sshd", "/usr/bin/sshd", "/usr/bin/ssh", "/usr/libexec/sftp-server",
  "/usr/libexec/ssh-keysign", "/usr/libexec/cydia", "/usr/lib/libsubstrate.dylib", "/usr/lib/substrate",
  "/usr/lib/libhooker.dylib", "/usr/lib/libsubstitute.dylib", "/usr/lib/TweakInject",
  "/usr/lib/libellekit.dylib", "/usr/lib/frida", "/usr/sbin/frida-server", "/usr/share/jailbreak",
  "/etc/apt", "/etc/ssh/sshd_config", "/private/etc/apt", "/private/etc/ssh/sshd_config",
  "/private/var/lib/apt", "/private/var/lib/cydia", "/private/var/stash", "/private/var/tmp/cydia.log",
  "/private/var/mobile/Library/SBSettings/Themes", "/private/var/cache/apt", "/private/var/log/syslog",
  "/private/var/jb", "/var/jb", "/private/preboot/jb", "/var/lib/apt", "/var/lib/cydia", "/var/cache/apt",
  "/var/binpack", "/var/checkra1n.dmg", "/var/lib/undecimus", "/private/jailbreak.txt",
  "/.installed_unc0ver", "/.bootstrapped_electra", "/.installed_dopamine", "/.bootstrapped",
  "/.cydia_no_stash", "/jb"
];

export const defaultIosJailbreakUrlSchemes: readonly string[] = [
  "cydia", "sileo", "zbra", "zebra", "filza", "undecimus", "activator", "installer", "dopamine", "palera1n"
];

export const defaultIosJailbreakImagePatterns: readonly string[] = [
  "mobilesubstrate", "substrate", "substitute", "tweakinject", "libhooker", "ellekit", "systemhook",
  "cycript", "sslkillswitch", "frida", "cynject", "rocketbootstrap", "applist", "pspawn"
];

export const defaultIosJailbreakEnvironmentVariables: readonly string[] = [
  "DYLD_INSERT_LIBRARIES", "_MSSafeMode", "_SafeMode", "_SubstituteSafeMode"
];

// Neither exists nor can be created: the root volume is read-only and the parent directory is missing.
const missingPath = "/.cinna-frida-missing/missing";
const benignImage = "/usr/lib/libSystem.B.dylib";
// App bundles, data and app-group containers, on devices and simulators.
const sandboxedMarkers = ["/containers/bundle/", "/containers/data/", "/containers/shared/"];

interface PathState {
  replacement?: NativePointer;
  hide?: boolean;
}

export function createIosJailbreakBypassModule(config: IosJailbreakBypassConfig = {}): AgentModule {
  return {
    name: "ios-jailbreak-bypass",
    enabled: config.enabled ?? true,
    setup(context) {
      const listeners: InvocationListener[] = [];
      const cleanups: Array<() => void> = [];
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }
        if (!ObjC.available) {
          context.setState("iosJailbreakBypass", { enabled: true, status: "idle", installedHooks: 0 });
          context.logger.info("Objective-C runtime not available; iOS jailbreak bypass idle");
          return;
        }
        const options: InstallOptions = {
          isHiddenPath: createPathMatcher(config.paths ?? defaultIosJailbreakPaths),
          urlSchemes: new Set((config.urlSchemes ?? defaultIosJailbreakUrlSchemes).map(scheme => scheme.toLowerCase())),
          imagePatterns: (config.imagePatterns ?? defaultIosJailbreakImagePatterns).map(pattern => pattern.toLowerCase()),
          environmentVariables: new Set(config.environmentVariables ?? defaultIosJailbreakEnvironmentVariables),
          listeners,
          cleanups,
          logger: context.logger,
          once: createOnceLogger(context.logger)
        };
        try {
          if (config.nativeHooks ?? true) {
            installNativeHooks(options, config.hotNativeHooks ?? false);
          }
          if (config.forkHook ?? true) {
            installForkHook(options);
          }
          if (config.dyldHooks ?? true) {
            installDyldHooks(options);
          }
          if (config.objcHooks ?? true) {
            installObjCHooks(options);
          }
        } catch (error) {
          context.logger.error("iOS jailbreak bypass setup failed", serializeError(error));
        }
        context.setState("iosJailbreakBypass", { enabled: true, installedHooks: listeners.length + cleanups.length });
        context.logger.info("iOS jailbreak bypass ready", { installedHooks: listeners.length + cleanups.length });
      }, Math.max(0, config.delayMs ?? 0));

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        for (const listener of listeners.splice(0).reverse()) {
          try {
            listener.detach();
          } catch (error) {
            context.logger.error("failed to detach iOS jailbreak-bypass hook", serializeError(error));
          }
        }
        // Cleanups revert replacements and release retained objects only after every listener is gone.
        for (const cleanup of cleanups.splice(0).reverse()) {
          try {
            cleanup();
          } catch (error) {
            context.logger.error("failed to restore iOS jailbreak-bypass state", serializeError(error));
          }
        }
        context.setState("iosJailbreakBypass", { enabled: true, installedHooks: 0 });
      };
    }
  };
}

/**
 * Builds the matcher used by the jailbreak bypass: exact paths and anything below them, compared after
 * canonicalization (see `canonicalIosPath`), so `/var/x`, `/private/var/x` and `/var/./x` match alike.
 */
export function createPathMatcher(paths: readonly string[]): (path: string) => boolean {
  const roots = paths.map(canonicalIosPath).filter(path => path.length > 1);
  return path => {
    const normalized = canonicalIosPath(path);
    return roots.some(root => normalized === root || normalized.startsWith(`${root}/`));
  };
}

/**
 * True for an absolute write target outside every app container (the classic "can I write outside the
 * sandbox?" probe, e.g. `/private/jailbreak.txt` or `/var/mobile/x.txt`). Relative paths and `/dev/` pass.
 */
export function isSandboxEscapePath(path: string): boolean {
  const canonical = canonicalIosPath(path);
  if (!canonical.startsWith("/") || canonical.startsWith("/dev/")) {
    return false;
  }
  const withSlash = `${canonical}/`;
  return !sandboxedMarkers.some(marker => withSlash.includes(marker));
}

/**
 * Lower-cases (the data volume is case-insensitive), collapses `//`, resolves `.`/`..` and maps the
 * `/var`, `/tmp` and `/etc` symlinks to their `/private/...` targets. Relative paths stay relative.
 */
export function canonicalIosPath(path: string): string {
  const trimmed = path.trim().toLowerCase();
  const absolute = trimmed.startsWith("/");
  const segments: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (absolute && ["var", "tmp", "etc"].includes(segments[0] ?? "")) {
    segments.unshift("private");
  }
  return `${absolute ? "/" : ""}${segments.join("/")}`;
}

interface InstallOptions {
  isHiddenPath(path: string): boolean;
  urlSchemes: Set<string>;
  imagePatterns: string[];
  environmentVariables: Set<string>;
  listeners: InvocationListener[];
  cleanups: Array<() => void>;
  logger: Logger;
  once: OnceLogger;
}

type OnceLogger = (target: string, message: string, metadata?: Record<string, unknown>) => void;

function createOnceLogger(logger: Logger): OnceLogger {
  const seen = new Set<string>();
  return (target, message, metadata = {}) => {
    const level = seen.has(target) ? "debug" : "info";
    seen.add(target);
    logger[level](message, { ...metadata });
  };
}

function installNativeHooks(options: InstallOptions, hot: boolean): void {
  const replacement = Memory.allocUtf8String(missingPath);
  const names = ["access", "stat", "lstat", "fopen", "opendir", ...(hot ? ["open"] : [])];
  for (const name of names) {
    push(options.listeners, attachExport(null, name, {
      onEnter(args) {
        const path = readCString(args[0]);
        if (path !== null && options.isHiddenPath(path)) {
          (this as InvocationContext & PathState).replacement = replacement;
          args[0] = replacement;
          options.once(`${name}:${path}`, "hiding jailbreak path", { api: name, path });
        }
      }
    }, { logger: options.logger }));
  }

  push(options.listeners, attachExport(null, "getenv", {
    onEnter(args) {
      const name = readCString(args[0]);
      (this as InvocationContext & PathState).hide = name !== null && options.environmentVariables.has(name);
    },
    onLeave(retval) {
      if ((this as InvocationContext & PathState).hide === true && !retval.isNull()) {
        retval.replace(NULL);
        options.once("getenv", "hiding jailbreak environment variable");
      }
    }
  }, { logger: options.logger }));
}

function installForkHook(options: InstallOptions): void {
  const fork = findExport(null, "fork", options.logger);
  if (fork === null) {
    return;
  }
  const failingFork = new NativeCallback(() => {
    options.once("fork", "failing fork() like the iOS sandbox does");
    return -1;
  }, "int", []);
  try {
    Interceptor.replace(fork, failingFork);
  } catch (error) {
    options.logger.warn("fork() replacement unavailable", serializeError(error));
    return;
  }
  options.cleanups.push(() => {
    Interceptor.revert(fork);
    // Keep the callback reachable until the revert above has happened.
    void failingFork;
  });
}

function installDyldHooks(options: InstallOptions): void {
  const benign = findDyldOwnedImageName(benignImage, options.logger);
  push(options.listeners, attachExport(null, "_dyld_get_image_name", {
    onLeave(retval) {
      const name = readCString(retval);
      if (name === null) {
        return;
      }
      const lower = name.toLowerCase();
      if (options.imagePatterns.some(pattern => lower.includes(pattern))) {
        retval.replace(benign);
        options.once(`dyld:${name}`, "hiding injected image from _dyld_get_image_name", { image: name });
      }
    }
  }, { logger: options.logger }));
}

function installObjCHooks(options: InstallOptions): void {
  const { NSString } = ObjC.classes;
  if (NSString === undefined) {
    return;
  }
  // Deliberately never released: a call still running at teardown may hold it as its argument.
  const missing = NSString.stringWithUTF8String_(Memory.allocUtf8String(missingPath)).retain();

  const rewritePath = (api: string, check: (path: string) => boolean): InvocationListenerCallbacks => ({
    onEnter(args) {
      const path = readObjCString(args[2]);
      if (path !== null && check(path)) {
        args[2] = missing.handle;
        options.once(`${api}:${path}`, "hiding jailbreak path", { api, path });
      }
    }
  });

  for (const method of ["- fileExistsAtPath:", "- fileExistsAtPath:isDirectory:", "- isReadableFileAtPath:"]) {
    push(options.listeners, hookObjCMethod({
      className: "NSFileManager",
      method,
      logger: options.logger,
      callbacks: rewritePath(`-[NSFileManager ${method.slice(2)}]`, options.isHiddenPath)
    }));
  }

  for (const method of ["- writeToFile:atomically:encoding:error:", "- writeToFile:atomically:"]) {
    push(options.listeners, hookObjCMethod({
      className: "NSString",
      method,
      logger: options.logger,
      callbacks: rewritePath(`-[NSString ${method.slice(2)}]`, isSandboxEscapePath)
    }));
  }

  if (ObjC.classes.UIApplication !== undefined) {
    push(options.listeners, hookObjCMethod({
      className: "UIApplication",
      method: "- canOpenURL:",
      logger: options.logger,
      callbacks: {
        onEnter(args) {
          const state = this as InvocationContext & PathState;
          state.hide = false;
          if (args[2].isNull()) {
            return;
          }
          try {
            const scheme = readObjCString(new ObjC.Object(args[2]).scheme().handle);
            state.hide = scheme !== null && options.urlSchemes.has(scheme.toLowerCase());
          } catch {
            state.hide = false;
          }
        },
        onLeave(retval) {
          if ((this as InvocationContext & PathState).hide === true) {
            retval.replace(ptr(0));
            options.once("canOpenURL", "hiding jailbreak URL scheme from canOpenURL:");
          }
        }
      }
    }));
  }
}

/**
 * Returns dyld's own copy of an image path, so callers that cache `_dyld_get_image_name` results never
 * hold a pointer into this script after unload. Falls back to a script-owned string.
 */
function findDyldOwnedImageName(suffix: string, logger: Logger): NativePointer {
  const countAddress = findExport(null, "_dyld_image_count", logger);
  const nameAddress = findExport(null, "_dyld_get_image_name", logger);
  if (countAddress !== null && nameAddress !== null) {
    const imageCount = new NativeFunction(countAddress, "uint32", []);
    const imageName = new NativeFunction(nameAddress, "pointer", ["uint32"]);
    const count = imageCount() as number;
    for (let index = 0; index < count; index += 1) {
      const name = imageName(index) as NativePointer;
      if (readCString(name)?.endsWith(suffix) === true) {
        return name;
      }
    }
  }
  return Memory.allocUtf8String(suffix);
}

function readCString(pointer: NativePointer): string | null {
  if (pointer.isNull()) {
    return null;
  }
  try {
    return pointer.readCString();
  } catch {
    return null;
  }
}

function push(listeners: InvocationListener[], listener: InvocationListener | null): void {
  if (listener !== null) {
    listeners.push(listener);
  }
}
