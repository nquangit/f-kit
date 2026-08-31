import { Java, withJava } from "../android/java.js";
import type { AgentContext, AgentModule } from "../core/agent.js";
import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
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
  includeProcess: true,
  includeAndroid: true,
  includeNativeModules: true,
  includeThreads: true,
  includeSignals: true,
  maxNativeSignals: 80,
  maxJavaClassSignals: 80,
  maxJavaMethodSignals: 80,
  scanNativeExports: true,
  scanNativeImports: true,
  scanNativeSymbols: true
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
  { category: "root-detection", indicator: "root", pattern: /\broot\b|rootbeer|magisk|zygisk|supersu|superuser|busybox|\bsu\b|\/su$|xposed/i },
  { category: "debugger", indicator: "debugger", pattern: /debugger|isdebuggerconnected|ptrace|tracerpid|anti[-_]?debug/i },
  { category: "instrumentation", indicator: "instrumentation", pattern: /frida|gum-js-loop|gadget|substrate|xposed|lsposed|riru/i }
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

      if (resolved.includeProcess) {
        const processInfo = collectProcessInfo(logger);
        context.setState("analysisProcess", processInfo);
        logger.info("process analysis", processInfo);
      }

      const nativeModules = resolved.includeNativeModules || resolved.includeSignals
        ? collectNativeModules(logger)
        : [];

      if (resolved.includeNativeModules) {
        context.setState("analysisNativeModules", nativeModules);
        logger.info("native modules loaded", nativeModules);
      }

      if (resolved.includeThreads) {
        const threads = collectThreadEntrypoints(logger);
        context.setState("analysisThreads", threads);
        logger.info("thread entrypoints", threads);
      }

      if (resolved.includeSignals) {
        const nativeSignals = collectNativeSignals(nativeModules, resolved, logger);
        context.setState("analysisNativeSignals", nativeSignals.signals);
        context.setState("analysisTechnologies", nativeSignals.technologies);
        logger.info("technology indicators", nativeSignals.technologies);
        logger.info("native analysis signals", nativeSignals.signals);
      }

      if (resolved.includeAndroid) {
        withJava(() => {
          const appInfo = collectAndroidAppInfo(logger);
          context.setState("analysisAndroidApp", appInfo);
          logger.info("android app analysis", appInfo);

          if (resolved.includeSignals) {
            const javaSignals = collectJavaSignals(resolved, logger);
            context.setState("analysisJavaSignals", javaSignals.signals);
            const mergedTechnologies = mergeTechnologies(
              context.state.values.analysisTechnologies as TechnologyIndicator[] | undefined,
              javaSignals.technologies
            );
            context.setState("analysisTechnologies", mergedTechnologies);
            logger.info("java analysis signals", javaSignals.signals);
            logger.info("technology indicators updated", mergedTechnologies);
          }
        }, { logger });
      } else if (!Java.available) {
        logger.info("Java VM not available; Android analysis skipped");
      }
    }
  };
}

function resolvePassiveAnalysisConfig(config: PassiveAnalysisConfig): Required<PassiveAnalysisConfig> {
  return {
    ...defaultPassiveAnalysisConfig,
    ...config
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

function collectNativeModules(logger: Logger): NativeModuleInfo[] {
  return safeValue(
    "Process.enumerateModules",
    () => Process.enumerateModules().map(moduleToInfo),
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

function collectAndroidAppInfo(logger: Logger): AndroidAppInfo | null {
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
      classLoaderCount: safeValue("Java.enumerateClassLoadersSync", () => Java.enumerateClassLoadersSync().length, null, logger)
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

  const classes = safeValue("Java.enumerateLoadedClassesSync", () => Java.enumerateLoadedClassesSync(), [], logger);
  for (const className of classes) {
    if (signals.length >= config.maxJavaClassSignals) {
      break;
    }
    addJavaNameMatches(className, "java-class", null);
  }

  for (const term of javaMethodSignalTerms) {
    if (signals.length >= config.maxJavaMethodSignals) {
      break;
    }

    const groups = safeValue("Java.enumerateMethods", () => Java.enumerateMethods(`*!*${term}*/isu`), [], logger);
    for (const group of groups) {
      for (const klass of group.classes) {
        for (const method of klass.methods) {
          if (signals.length >= config.maxJavaMethodSignals) {
            break;
          }
          addJavaNameMatches(`${klass.name}!${method}`, "java-method", null);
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

