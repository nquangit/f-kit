import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { isAppNativeModule, type NativeModuleScope } from "../native/inspection.js";
import { ObjC } from "./objc.js";

export interface IosAppInfo {
  bundleIdentifier: string | null;
  name: string | null;
  version: string | null;
  build: string | null;
  executable: string | null;
  minimumOSVersion: string | null;
  bundlePath: string | null;
  homePath: string | null;
  tmpPath: string | null;
  osVersion: string | null;
}

export interface ObjCClassListOptions {
  /** `app` (default) keeps classes implemented in the app bundle, `all` includes system frameworks. */
  scope?: NativeModuleScope;
  name?: string | RegExp;
  maxResults?: number;
  /** Extra module path prefixes that count as app-owned, e.g. a framework loaded from a custom location. */
  appPaths?: string[];
}

export interface ObjCMethodListOptions {
  name?: string | RegExp;
  /** Include methods inherited from superclasses. Defaults to false: own methods only. */
  inherited?: boolean;
}

/** Reads bundle metadata from NSBundle/NSProcessInfo. Returns null outside an Objective-C process. */
export function getIosAppInfo(logger: Logger = createLogger("ios.inspect")): IosAppInfo | null {
  if (!ObjC.available) {
    return null;
  }
  try {
    const { NSBundle, NSProcessInfo } = ObjC.classes;
    const bundle = NSBundle.mainBundle();
    const info = bundle.infoDictionary();
    const processInfo = NSProcessInfo.processInfo();
    const environment = processInfo.environment();
    const infoValue = (key: string): string | null => objectToString(info === null ? null : info.objectForKey_(key));
    return {
      bundleIdentifier: objectToString(bundle.bundleIdentifier()),
      name: infoValue("CFBundleDisplayName") ?? infoValue("CFBundleName"),
      version: infoValue("CFBundleShortVersionString"),
      build: infoValue("CFBundleVersion"),
      executable: infoValue("CFBundleExecutable"),
      minimumOSVersion: infoValue("MinimumOSVersion"),
      bundlePath: objectToString(bundle.bundlePath()),
      homePath: objectToString(environment.objectForKey_("HOME")),
      tmpPath: objectToString(environment.objectForKey_("TMPDIR")),
      osVersion: objectToString(processInfo.operatingSystemVersionString())
    };
  } catch (error) {
    logger.error("failed to read iOS app info", serializeError(error));
    return null;
  }
}

/**
 * Lists loaded Objective-C class names. `scope: "app"` asks the runtime only for classes owned by
 * app-bundle modules, which is far cheaper than walking every system class.
 */
export function listObjCClasses(options: ObjCClassListOptions = {}): string[] {
  if (!ObjC.available) {
    return [];
  }
  const scope = options.scope ?? "app";
  const result = scope === "app"
    ? ObjC.enumerateLoadedClassesSync({
        ownedBy: new ModuleMap(module => isAppNativeModule(module, { appPaths: options.appPaths }))
      })
    : ObjC.enumerateLoadedClassesSync();
  const names = new Set<string>();
  for (const classNames of Object.values(result)) {
    for (const name of classNames) {
      if (matches(name, options.name)) {
        names.add(name);
      }
    }
  }
  const sorted = [...names].sort();
  return options.maxResults === undefined ? sorted : sorted.slice(0, Math.max(0, Math.floor(options.maxResults)));
}

/** Lists Frida-style method names (`- selector:` / `+ selector`) of one class. */
export function listObjCMethods(className: string, options: ObjCMethodListOptions = {}): string[] {
  if (!ObjC.available) {
    return [];
  }
  const klass = ObjC.classes[className];
  if (klass === undefined) {
    throw new Error(`Objective-C class not loaded: ${className}`);
  }
  const methods = options.inherited === true ? klass.$methods : klass.$ownMethods;
  return methods.filter(method => matches(method, options.name)).sort();
}

function objectToString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  try {
    return String(value);
  } catch {
    return null;
  }
}

function matches(value: string, pattern: string | RegExp | undefined): boolean {
  if (pattern === undefined) {
    return true;
  }
  if (typeof pattern === "string") {
    return value.toLowerCase().includes(pattern.toLowerCase());
  }
  pattern.lastIndex = 0;
  return pattern.test(value);
}
