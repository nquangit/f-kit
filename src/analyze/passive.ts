import { Java, withJava } from "../android/java.js";
import type { AgentContext, AgentModule } from "../core/agent.js";
import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { getIosAppInfo } from "../ios/inspection.js";
import { ObjC } from "../ios/objc.js";
import { listNativeModules } from "../native/inspection.js";
import type {
  AnalysisSignal,
  AnalysisSignalCategory,
  AnalysisSignalSource,
  AndroidAppInfo,
  NativeModuleInfo,
  PassiveAnalysisConfig,
  ProcessAnalysisInfo,
  TechnologyIndicator,
  ThreadEntrypointInfo
} from "./types.js";

type JavaObject = Record<string, unknown>;

interface SignalRule {
  category: AnalysisSignalCategory;
  indicator: string;
  pattern: RegExp;
}

interface TechnologyRule {
  name: string;
  indicator: string;
  pattern: RegExp;
}

const defaultPassiveAnalysisConfig: Required<PassiveAnalysisConfig> = {
  enabled: true,
  delayMs: 500,
  includeProcess: true,
  includeAndroid: true,
  includeIos: true,
  includeNativeModules: true,
  includeThreads: true,
  includeSignals: true,
  nativeModuleScope: "app",
  appPackageName: null,
  appNativePaths: [],
  maxLogItems: 40,
  maxNativeSignals: 80,
  maxJavaClassSignals: 80,
  maxJavaMethodSignals: 80,
  scanNativeExports: false,
  scanNativeImports: false,
  scanNativeSymbols: false,
  scanJavaClasses: false,
  scanJavaMethods: false
};

const technologyRules: TechnologyRule[] = [
  { name: "Flutter", indicator: "flutter", pattern: /flutter|libapp\.so|dart/i },
  { name: "React Native", indicator: "react-native", pattern: /reactnative|react[-_.]?native|com\.facebook\.react|libreactnativejni/i },
  { name: "Hermes", indicator: "hermes", pattern: /hermes|libhermes/i },
  { name: "JavaScriptCore", indicator: "javascriptcore", pattern: /jsc|javascriptcore|jscexecutor/i },
  { name: "Unity/IL2CPP", indicator: "unity-il2cpp", pattern: /unity|il2cpp|libunity|libil2cpp/i },
  { name: "Mono/Xamarin", indicator: "mono-xamarin", pattern: /mono|xamarin/i },
  { name: "Cocos", indicator: "cocos", pattern: /cocos2d|libcocos/i },
  { name: "Unreal", indicator: "unreal", pattern: /unreal|\bue4\b|libue4/i }
];

const signalRules: SignalRule[] = [
  { category: "ssl-pinning", indicator: "certificate-pinning", pattern: /certificatepinner|pinning|pinner|pin\b|trustmanager|x509|certificate|hostnameverifier|sslcontext|trustkit|networksecurity/i },
  { category: "root-detection", indicator: "root", pattern: /\broot\b|rootbeer|magisk|zygisk|supersu|superuser|busybox|\bsu\b|\/su$|xposed|jailbr(?:ea|o)k|cydia|sileo|dopamine|palera1n/i },
  { category: "debugger", indicator: "debugger", pattern: /debugger|isdebuggerconnected|ptrace|tracerpid|anti[-_]?debug/i },
  { category: "instrumentation", indicator: "instrumentation", pattern: /frida|gum-js-loop|gadget|substrate|substitute|libhooker|ellekit|tweakinject|xposed|lsposed|riru/i }
];

const javaMethodSignalTerms = [
  "root",
  "magisk",
  "zygisk",
  "xposed",
  "frida",
  "debug",
  "ssl",
  "pin",
  "trust",
  "certificate",
  "x509"
];

export function createPassiveAnalysisModule(config: PassiveAnalysisConfig = {}): AgentModule {
  const resolved = resolvePassiveAnalysisConfig(config);

  return {
    name: "passive-analysis",
    enabled: resolved.enabled,
    setup(context: AgentContext) {
      const logger = context.logger;
      const delayMs = Math.max(0, resolved.delayMs);
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }
        try {
          runPassiveAnalysis(context, resolved, () => stopped);
        } catch (error) {
          context.setState("passiveAnalysis", {
            status: "failed",
            delayMs,
            deepNativeScan: resolved.scanNativeExports
              || resolved.scanNativeImports
              || resolved.scanNativeSymbols,
            javaMethodScan: resolved.scanJavaMethods,
            error: serializeError(error)
          });
          logger.error("passive analysis failed", serializeError(error));
        }
      }, delayMs);

      context.setState("passiveAnalysis", {
        status: "scheduled",
        delayMs,
        deepNativeScan: resolved.scanNativeExports
          || resolved.scanNativeImports
          || resolved.scanNativeSymbols,
        javaMethodScan: resolved.scanJavaMethods
      });
      logger.info("passive analysis scheduled", { delayMs });

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        context.setState("passiveAnalysis", {
          status: "stopped",
          delayMs,
          deepNativeScan: resolved.scanNativeExports
            || resolved.scanNativeImports
            || resolved.scanNativeSymbols,
          javaMethodScan: resolved.scanJavaMethods
        });
      };
    }
  };
}

function runPassiveAnalysis(
  context: AgentContext,
  config: Required<PassiveAnalysisConfig>,
  isStopped: () => boolean
): void {
  const logger = context.logger;
  context.setState("passiveAnalysis", {
    status: "running",
    delayMs: config.delayMs,
    deepNativeScan: config.scanNativeExports
      || config.scanNativeImports
      || config.scanNativeSymbols,
    javaMethodScan: config.scanJavaMethods
  });

  logger.debug("passive analysis phase starting", { phase: "process" });
  if (config.includeProcess) {
    const processInfo = collectProcessInfo(logger);
    context.setState("analysisProcess", processInfo);
    logger.info("process analysis", processInfo);
  }

  if (isStopped()) {
    return;
  }

  logger.debug("passive analysis phase starting", { phase: "native-modules" });
  const nativeModules = config.includeNativeModules || config.includeSignals
    ? collectNativeModules(config, logger)
    : [];

  if (config.includeNativeModules) {
    context.setState("analysisNativeModules", nativeModules);
    logAnalysisCollection(logger, "native modules loaded", nativeModules, config.maxLogItems);
  }

  if (isStopped()) {
    return;
  }

  if (config.includeThreads) {
    logger.debug("passive analysis phase starting", { phase: "threads" });
    const threads = collectThreadEntrypoints(logger);
    context.setState("analysisThreads", threads);
    logAnalysisCollection(logger, "thread entrypoints", threads, config.maxLogItems);
  }

  if (isStopped()) {
    return;
  }

  if (config.includeSignals) {
    logger.debug("passive analysis phase starting", {
      phase: "native-signals",
      scanExports: config.scanNativeExports,
      scanImports: config.scanNativeImports,
      scanSymbols: config.scanNativeSymbols
    });
    const nativeSignals = collectNativeSignals(nativeModules, config, logger);
    context.setState("analysisNativeSignals", nativeSignals.signals);
    context.setState("analysisTechnologies", nativeSignals.technologies);
    logAnalysisCollection(logger, "technology indicators", nativeSignals.technologies, config.maxLogItems);
    logAnalysisCollection(logger, "native analysis signals", nativeSignals.signals, config.maxLogItems);
  }

  if (isStopped()) {
    return;
  }

  if (config.includeIos && ObjC.available) {
    const iosApp = getIosAppInfo(logger);
    if (iosApp !== null) {
      context.setState("analysisIosApp", iosApp);
      logger.info("ios app analysis", iosApp);
    }
  }

  if (isStopped()) {
    return;
  }

  if (config.includeAndroid && Java.available) {
    logger.debug("passive analysis phase starting", { phase: "android-java" });
    withJava(() => {
      if (isStopped()) {
        return;
      }
      const appInfo = collectAndroidAppInfo(logger, config.scanJavaClasses);
      context.setState("analysisAndroidApp", appInfo);
      logger.info("android app analysis", appInfo);

      if (config.includeSignals) {
        const javaSignals = collectJavaSignals(config, logger);
        context.setState("analysisJavaSignals", javaSignals.signals);
        const mergedTechnologies = mergeTechnologies(
          context.state.values.analysisTechnologies as TechnologyIndicator[] | undefined,
          javaSignals.technologies
        );
        context.setState("analysisTechnologies", mergedTechnologies);
        logAnalysisCollection(logger, "java analysis signals", javaSignals.signals, config.maxLogItems);
        logAnalysisCollection(logger, "technology indicators updated", mergedTechnologies, config.maxLogItems);
      }
      context.setState("passiveAnalysis", {
        status: "complete",
        delayMs: config.delayMs,
        deepNativeScan: config.scanNativeExports
          || config.scanNativeImports
          || config.scanNativeSymbols,
        javaMethodScan: config.scanJavaMethods
      });
    }, { logger });
  } else {
    if (config.includeAndroid && !Java.available && !ObjC.available) {
      logger.info("Java VM not available; Android analysis skipped");
    }
    context.setState("passiveAnalysis", {
      status: "complete",
      delayMs: config.delayMs,
      deepNativeScan: config.scanNativeExports
        || config.scanNativeImports
        || config.scanNativeSymbols,
      javaMethodScan: config.scanJavaMethods
    });
  }
}

function logAnalysisCollection<T>(
  logger: Logger,
  message: string,
  items: T[],
  maxItems: number
): void {
  const limit = Math.max(0, Math.floor(maxItems));
  const visibleItems = items.slice(0, limit);
  logger.info(message, {
    total: items.length,
    shown: visibleItems.length,
    truncated: visibleItems.length < items.length,
    items: visibleItems
  });
}

function resolvePassiveAnalysisConfig(config: PassiveAnalysisConfig): Required<PassiveAnalysisConfig> {
  const resolved = {
    ...defaultPassiveAnalysisConfig,
    ...config
  };
  return {
    ...resolved,
    delayMs: Number.isFinite(resolved.delayMs) ? Math.max(0, resolved.delayMs) : 500,
    maxLogItems: Number.isFinite(resolved.maxLogItems) ? Math.max(0, resolved.maxLogItems) : 40
  };
}

function collectProcessInfo(logger: Logger): ProcessAnalysisInfo {
  return {
    pid: Process.id,
    arch: Process.arch,
    platform: Process.platform,
    pointerSize: Process.pointerSize,
    pageSize: Process.pageSize,
    codeSigningPolicy: Process.codeSigningPolicy,
    debuggerAttached: safeValue("Process.isDebuggerAttached", () => Process.isDebuggerAttached(), false, logger),
    currentThreadId: Process.getCurrentThreadId(),
    currentDir: safeValue("Process.getCurrentDir", () => Process.getCurrentDir(), null, logger),
    homeDir: safeValue("Process.getHomeDir", () => Process.getHomeDir(), null, logger),
    tmpDir: safeValue("Process.getTmpDir", () => Process.getTmpDir(), null, logger),
    mainModule: moduleToInfo(Process.mainModule)
  };
}

function collectNativeModules(config: Required<PassiveAnalysisConfig>, logger: Logger): NativeModuleInfo[] {
  return safeValue(
    "Process.enumerateModules",
    () => listNativeModules({
      scope: config.nativeModuleScope,
      packageName: config.appPackageName,
      appPaths: config.appNativePaths
    }).map(module => ({
      name: module.name,
      base: module.base,
      size: module.size,
      path: module.path
    })),
    [],
    logger
  );
}

function collectThreadEntrypoints(logger: Logger): ThreadEntrypointInfo[] {
  const modules = new ModuleMap();
  return safeValue(
    "Process.enumerateThreads",
    () => Process.enumerateThreads().map(thread => ({
      id: Number(thread.id),
      name: thread.name ?? null,
      state: thread.state,
      entrypointRoutine: thread.entrypoint?.routine.toString() ?? null,
      entrypointModule: thread.entrypoint === undefined ? null : modules.findName(thread.entrypoint.routine),
      entrypointParameter: thread.entrypoint?.parameter?.toString() ?? null
    })),
    [],
    logger
  );
}

function collectAndroidAppInfo(logger: Logger, scanClassLoaders: boolean): AndroidAppInfo | null {
  if (!Java.available) {
    return null;
  }

  return safeValue("Android app info", () => {
    const ActivityThread = Java.use("android.app.ActivityThread") as JavaObject;
    const currentApplication = ActivityThread.currentApplication as (() => JavaObject | null) | undefined;
    const app = currentApplication?.();
    if (app === null || app === undefined) {
      return null;
    }

    const context = (callJava(app, "getApplicationContext") ?? app) as JavaObject;
    const packageName = toNullableString(callJava(context, "getPackageName"));
    const packageManager = callJava(context, "getPackageManager") as JavaObject | null;
    const appInfo = callJava(context, "getApplicationInfo") as JavaObject | null;
    const packageInfo = packageManager !== null && packageName !== null
      ? safeValue("PackageManager.getPackageInfo", () => callJava(packageManager, "getPackageInfo", packageName, 0) as JavaObject | null, null, logger)
      : null;

    const ApplicationInfo = Java.use("android.content.pm.ApplicationInfo") as JavaObject;
    const flags = toNullableNumber(readJavaField(appInfo, "flags"));
    const debugFlag = toNullableNumber(readJavaField(ApplicationInfo, "FLAG_DEBUGGABLE"));

    return {
      packageName,
      label: packageManager !== null && appInfo !== null
        ? toNullableString(callJava(packageManager, "getApplicationLabel", appInfo))
        : null,
      versionName: toNullableString(readJavaField(packageInfo, "versionName")),
      versionCode: stringifyNullable(readJavaField(packageInfo, "versionCode")),
      longVersionCode: packageInfo === null
        ? null
        : stringifyNullable(safeValue("PackageInfo.getLongVersionCode", () => callJava(packageInfo, "getLongVersionCode"), null, logger)),
      processName: toNullableString(readJavaField(appInfo, "processName")),
      sourceDir: toNullableString(readJavaField(appInfo, "sourceDir")),
      publicSourceDir: toNullableString(readJavaField(appInfo, "publicSourceDir")),
      splitSourceDirs: javaArrayToStrings(readJavaField(appInfo, "splitSourceDirs")),
      splitPublicSourceDirs: javaArrayToStrings(readJavaField(appInfo, "splitPublicSourceDirs")),
      nativeLibraryDir: toNullableString(readJavaField(appInfo, "nativeLibraryDir")),
      dataDir: toNullableString(readJavaField(appInfo, "dataDir")),
      targetSdkVersion: toNullableNumber(readJavaField(appInfo, "targetSdkVersion")),
      minSdkVersion: toNullableNumber(readJavaField(appInfo, "minSdkVersion")),
      flags,
      debuggable: flags === null || debugFlag === null ? null : (flags & debugFlag) !== 0,
      sharedLibraryFiles: javaArrayToStrings(readJavaField(appInfo, "sharedLibraryFiles")),
      classLoaderCount: scanClassLoaders
        ? safeValue("Java.enumerateClassLoadersSync", () => Java.enumerateClassLoadersSync().length, null, logger)
        : null
    };
  }, null, logger);
}

function collectNativeSignals(
  modules: NativeModuleInfo[],
  config: Required<PassiveAnalysisConfig>,
  logger: Logger
): { signals: AnalysisSignal[]; technologies: TechnologyIndicator[] } {
  const signals: AnalysisSignal[] = [];
  const technologies: TechnologyIndicator[] = [];
  const seenSignals = new Set<string>();
  const seenTechnologies = new Set<string>();

  for (const moduleInfo of modules) {
    addNameMatches(moduleInfo.name, "native-module", moduleInfo.name, null, moduleInfo.base);
    addNameMatches(moduleInfo.path, "native-module", moduleInfo.name, null, moduleInfo.base);
  }

  if (!config.scanNativeExports && !config.scanNativeImports && !config.scanNativeSymbols) {
    return { signals, technologies };
  }

  for (const moduleInfo of modules) {
    if (signals.length >= config.maxNativeSignals) {
      break;
    }

    const module = safeValue("Process.getModuleByName", () => Process.getModuleByName(moduleInfo.name), null, logger);
    if (module === null) {
      continue;
    }

    if (config.scanNativeExports) {
      for (const item of safeValue("Module.enumerateExports", () => module.enumerateExports(), [], logger)) {
        if (signals.length >= config.maxNativeSignals) {
          break;
        }
        addNameMatches(item.name, "native-export", moduleInfo.name, moduleInfo.name, item.address.toString());
      }
    }

    if (config.scanNativeImports) {
      for (const item of safeValue("Module.enumerateImports", () => module.enumerateImports(), [], logger)) {
        if (signals.length >= config.maxNativeSignals) {
          break;
        }
        addNameMatches(item.name, "native-import", moduleInfo.name, item.module ?? moduleInfo.name, item.address?.toString() ?? null);
      }
    }

    if (config.scanNativeSymbols) {
      for (const item of safeValue("Module.enumerateSymbols", () => module.enumerateSymbols(), [], logger)) {
        if (signals.length >= config.maxNativeSignals) {
          break;
        }
        addNameMatches(item.name, "native-symbol", moduleInfo.name, moduleInfo.name, item.address.toString());
      }
    }
  }

  return { signals, technologies };

  function addNameMatches(
    name: string,
    source: AnalysisSignalSource,
    evidence: string,
    moduleName: string | null,
    address: string | null
  ): void {
    for (const technology of matchTechnologies(name)) {
      const key = `${technology.name}:${source}:${evidence}`;
      if (!seenTechnologies.has(key)) {
        seenTechnologies.add(key);
        technologies.push({
          name: technology.name,
          source,
          indicator: technology.indicator,
          evidence,
          moduleName
        });
      }
    }

    for (const rule of matchSignalRules(name)) {
      if (signals.length >= config.maxNativeSignals) {
        return;
      }
      const key = `${rule.category}:${rule.indicator}:${source}:${moduleName ?? ""}:${name}`;
      if (seenSignals.has(key)) {
        continue;
      }
      seenSignals.add(key);
      signals.push({
        category: rule.category,
        source,
        indicator: rule.indicator,
        name,
        moduleName,
        address
      });
    }
  }
}

function collectJavaSignals(
  config: Required<PassiveAnalysisConfig>,
  logger: Logger
): { signals: AnalysisSignal[]; technologies: TechnologyIndicator[] } {
  const signals: AnalysisSignal[] = [];
  const technologies: TechnologyIndicator[] = [];
  const seenSignals = new Set<string>();
  const seenTechnologies = new Set<string>();

  if (config.scanJavaClasses) {
    const classes = safeValue("Java.enumerateLoadedClassesSync", () => Java.enumerateLoadedClassesSync(), [], logger);
    for (const className of classes) {
      if (signals.length >= config.maxJavaClassSignals) {
        break;
      }
      addJavaNameMatches(className, "java-class", null);
    }
  }

  if (config.scanJavaMethods) {
    // Method cap counts only method signals, so a busy class scan cannot starve it.
    const classSignalCount = signals.length;
    const methodLimitReached = () => signals.length - classSignalCount >= config.maxJavaMethodSignals;
    for (const term of javaMethodSignalTerms) {
      if (methodLimitReached()) {
        break;
      }

      const groups = safeValue("Java.enumerateMethods", () => Java.enumerateMethods(`*!*${term}*/isu`), [], logger);
      for (const group of groups) {
        for (const klass of group.classes) {
          for (const method of klass.methods) {
            if (methodLimitReached()) {
              break;
            }
            addJavaNameMatches(`${klass.name}!${method}`, "java-method", null);
          }
        }
      }
    }
  }

  return { signals, technologies };

  function addJavaNameMatches(name: string, source: AnalysisSignalSource, moduleName: string | null): void {
    for (const technology of matchTechnologies(name)) {
      const key = `${technology.name}:${source}:${name}`;
      if (!seenTechnologies.has(key)) {
        seenTechnologies.add(key);
        technologies.push({
          name: technology.name,
          source,
          indicator: technology.indicator,
          evidence: name,
          moduleName
        });
      }
    }

    for (const rule of matchSignalRules(name)) {
      const key = `${rule.category}:${rule.indicator}:${source}:${name}`;
      if (seenSignals.has(key)) {
        continue;
      }
      seenSignals.add(key);
      signals.push({
        category: rule.category,
        source,
        indicator: rule.indicator,
        name,
        moduleName,
        address: null
      });
    }
  }
}

function moduleToInfo(module: Module): NativeModuleInfo {
  return {
    name: module.name,
    base: module.base.toString(),
    size: module.size,
    path: module.path
  };
}

function matchTechnologies(name: string): TechnologyRule[] {
  return technologyRules.filter(rule => rule.pattern.test(name));
}

function matchSignalRules(name: string): SignalRule[] {
  return signalRules.filter(rule => rule.pattern.test(name));
}

function mergeTechnologies(
  current: TechnologyIndicator[] | undefined,
  next: TechnologyIndicator[]
): TechnologyIndicator[] {
  const merged: TechnologyIndicator[] = [];
  const seen = new Set<string>();

  for (const item of [...(current ?? []), ...next]) {
    const key = `${item.name}:${item.source}:${item.evidence}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(item);
  }

  return merged;
}

function readJavaField(target: JavaObject | null | undefined, name: string): unknown {
  if (target === null || target === undefined) {
    return null;
  }

  try {
    const value = target[name] as { value?: unknown } | unknown;
    if (typeof value === "object" && value !== null && "value" in value) {
      return value.value;
    }
    return value;
  } catch {
    return null;
  }
}

function callJava(target: JavaObject, methodName: string, ...args: unknown[]): unknown {
  const method = target[methodName];
  if (typeof method !== "function") {
    return null;
  }
  return method.apply(target, args);
}

function javaArrayToStrings(value: unknown): string[] {
  if (value === null || value === undefined) {
    return [];
  }

  if (Array.isArray(value)) {
    return value.map(item => String(item));
  }

  const arrayLike = value as { length?: number } & Record<number, unknown>;
  if (typeof arrayLike.length !== "number") {
    return [];
  }

  const output: string[] = [];
  for (let index = 0; index < arrayLike.length; index += 1) {
    output.push(String(arrayLike[index]));
  }
  return output;
}

function stringifyNullable(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value);
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value);
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safeValue<T>(label: string, action: () => T, fallback: T, logger: Logger): T {
  try {
    return action();
  } catch (error) {
    logger.debug("analysis probe failed", { probe: label, error: serializeError(error) });
    return fallback;
  }
}

export function createPassiveAnalysisLogger(namespace = "analysis.passive"): Logger {
  return createLogger(namespace);
}

