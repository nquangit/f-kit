import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";

export type NativeModuleScope = "all" | "app";
export type NativeFunctionSource = "export" | "symbol";

export interface NativeModuleListOptions {
  scope?: NativeModuleScope;
  packageName?: string | null;
  appPaths?: string[];
  name?: string | RegExp;
}

export interface NativeModuleDetails {
  name: string;
  base: string;
  size: number;
  path: string;
  appOwned: boolean;
}

export interface NativeFunctionListOptions {
  sources?: NativeFunctionSource[];
  name?: string | RegExp;
  maxResults?: number;
}

export interface NativeFunctionSearchOptions {
  scope?: NativeModuleScope;
  packageName?: string | null;
  appPaths?: string[];
  moduleName?: string | RegExp;
  sources?: NativeFunctionSource[];
  maxResults?: number;
  maxPerModule?: number;
}

export interface NativeFunctionDetails {
  moduleName: string;
  name: string;
  address: string;
  offset: string;
  size: number | null;
  source: NativeFunctionSource;
}

export interface NativeAddressDetails {
  address: string;
  moduleName: string | null;
  modulePath: string | null;
  offset: string | null;
  symbol: string | null;
}

// Paths are compared lower-cased, so "/system/" also covers iOS "/System/Library/...".
const systemPathPrefixes = [
  "/apex/",
  "/system/",
  "/system_ext/",
  "/vendor/",
  "/product/",
  "/odm/",
  "/usr/lib/",
  "/developer/",
  "/private/preboot/",
  "/var/jb/",
  "/private/var/jb/"
];

const appPathPrefixes = [
  "/data/app/",
  "/data/app-lib/",
  "/data/data/",
  "/data/user/",
  "/data/user_de/",
  "/mnt/expand/"
];

// iOS app bundles live under .../Containers/Bundle/Application/<UUID>/ on devices and simulators.
const appPathMarkers = ["/containers/bundle/application/"];

/**
 * Returns loaded modules without performing symbol enumeration. `scope: "app"`
 * uses Android install/data paths, iOS app bundle paths and optional package-specific paths.
 */
export function listNativeModules(options: NativeModuleListOptions = {}): NativeModuleDetails[] {
  const scope = options.scope ?? "all";
  return Process.enumerateModules()
    .map(module => ({
      name: module.name,
      base: module.base.toString(),
      size: module.size,
      path: module.path,
      appOwned: isAppNativeModule(module, options)
    }))
    .filter(module => scope === "all" || module.appOwned)
    .filter(module => matches(module.name, options.name) || matches(module.path, options.name));
}

export function listAppNativeModules(
  options: Omit<NativeModuleListOptions, "scope"> = {}
): NativeModuleDetails[] {
  return listNativeModules({ ...options, scope: "app" });
}

export function printNativeModules(
  options: NativeModuleListOptions = {},
  logger: Logger = createLogger("native.inspect")
): NativeModuleDetails[] {
  const modules = listNativeModules(options);
  logger.info("native modules", {
    scope: options.scope ?? "all",
    total: modules.length,
    items: modules
  });
  return modules;
}

export function isAppNativeModule(
  module: Pick<Module, "name" | "path">,
  options: Pick<NativeModuleListOptions, "packageName" | "appPaths"> = {}
): boolean {
  const path = normalizePath(module.path);
  if (path.length === 0 || systemPathPrefixes.some(prefix => path.startsWith(prefix))) {
    return false;
  }

  const explicitPaths = (options.appPaths ?? []).filter(prefix => prefix.trim().length > 0);
  if (explicitPaths.some(prefix => path.startsWith(normalizePath(prefix)))) {
    return true;
  }

  const packageName = options.packageName?.trim().toLowerCase();
  if (packageName !== undefined && packageName.length > 0 && path.includes(packageName)) {
    return true;
  }

  if (!appPathPrefixes.some(prefix => path.startsWith(prefix))
    && !appPathMarkers.some(marker => path.includes(marker))) {
    return false;
  }

  // Instrumentation helpers are commonly injected from these locations and are
  // not application-owned even though they live under the app paths.
  return !path.includes("/re.frida.server/")
    && !path.includes("/frida-gadget")
    && !path.includes("/fridagadget")
    && !path.startsWith("/data/local/tmp/");
}

/** Performs export/symbol enumeration only when explicitly called. */
export function listNativeFunctions(
  moduleName: string,
  options: NativeFunctionListOptions = {}
): NativeFunctionDetails[] {
  const module = Process.getModuleByName(moduleName);
  const sources = options.sources ?? ["export"];
  const maxResults = normalizeLimit(options.maxResults);
  const output: NativeFunctionDetails[] = [];
  const seen = new Set<string>();
  if (maxResults === 0) {
    return output;
  }

  if (sources.includes("export")) {
    for (const item of module.enumerateExports()) {
      if (item.type !== "function" || !matches(item.name, options.name)) {
        continue;
      }
      add(item.name, item.address, null, "export");
      if (output.length >= maxResults) {
        return output;
      }
    }
  }

  if (sources.includes("symbol")) {
    for (const item of module.enumerateSymbols()) {
      if (item.type !== "function" || !matches(item.name, options.name)) {
        continue;
      }
      add(item.name, item.address, item.size ?? null, "symbol");
      if (output.length >= maxResults) {
        return output;
      }
    }
  }

  return output;

  function add(name: string, address: NativePointer, size: number | null, source: NativeFunctionSource): void {
    const key = `${name}:${address}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    output.push({
      moduleName: module.name,
      name,
      address: address.toString(),
      offset: address.sub(module.base).toString(),
      size,
      source
    });
  }
}

export function findJniFunctions(
  moduleName: string,
  options: Omit<NativeFunctionListOptions, "name"> = {}
): NativeFunctionDetails[] {
  return listNativeFunctions(moduleName, {
    sources: options.sources ?? ["export", "symbol"],
    maxResults: options.maxResults,
    name: /(^Java_)|JNI_OnLoad|JNI_OnUnload/
  });
}

/** Searches functions across app modules by default. System-wide symbol scans are explicit. */
export function searchNativeFunctions(
  name: string | RegExp,
  options: NativeFunctionSearchOptions = {}
): NativeFunctionDetails[] {
  const maxResults = normalizeLimit(options.maxResults);
  const maxPerModule = normalizeLimit(options.maxPerModule);
  const output: NativeFunctionDetails[] = [];
  if (maxResults === 0 || maxPerModule === 0) {
    return output;
  }
  const modules = listNativeModules({
    scope: options.scope ?? "app",
    packageName: options.packageName,
    appPaths: options.appPaths,
    name: options.moduleName
  });

  for (const module of modules) {
    try {
      const remaining = Math.max(0, maxResults - output.length);
      output.push(...listNativeFunctions(module.name, {
        sources: options.sources,
        name,
        maxResults: Math.min(maxPerModule, remaining)
      }));
    } catch {
      // Modules can unload while the snapshot is being inspected.
    }
    if (output.length >= maxResults) {
      break;
    }
  }
  return output;
}

export function describeNativeAddress(address: NativePointer): NativeAddressDetails {
  const module = Process.findModuleByAddress(address);
  const symbol = DebugSymbol.fromAddress(address);
  return {
    address: address.toString(),
    moduleName: module?.name ?? null,
    modulePath: module?.path ?? null,
    offset: module === null ? null : address.sub(module.base).toString(),
    symbol: symbol.name ?? null
  };
}

export function printNativeFunctions(
  moduleName: string,
  options: NativeFunctionListOptions = {},
  logger: Logger = createLogger("native.inspect")
): NativeFunctionDetails[] {
  try {
    const functions = listNativeFunctions(moduleName, options);
    logger.info("native functions", { moduleName, total: functions.length, items: functions });
    return functions;
  } catch (error) {
    logger.error("failed to inspect native functions", {
      moduleName,
      error: serializeError(error)
    });
    return [];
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

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase();
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, Math.floor(value));
}
