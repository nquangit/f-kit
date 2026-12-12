import {
  createDetectionHooksModule,
  createFileIoMonitorModule,
  createPassiveAnalysisModule,
  type DetectionHooksConfig,
  type FileIoMonitorConfig,
  type PassiveAnalysisConfig
} from "./analyze/index.js";
import {
  Java,
  createAndroidCertRepinningModule,
  createAndroidRootBypassModule,
  createAndroidSslPinningBypassModule,
  monitorJniRegistrations,
  type AndroidCertRepinningConfig,
  type AndroidRootBypassConfig,
  type AndroidSslPinningBypassConfig
} from "./android/index.js";
import { runAgent, type AgentContext } from "./core/agent.js";
import {
  ObjC,
  createIosJailbreakBypassModule,
  createIosSslPinningBypassModule,
  getIosAppInfo,
  listObjCClasses,
  listObjCMethods,
  type IosJailbreakBypassConfig,
  type IosSslPinningBypassConfig
} from "./ios/index.js";
import {
  configureLogger,
  createLogger,
  LogLevel,
  type Logger,
  type LoggerOptions
} from "./core/logger.js";
import type { JsonValue } from "./core/serialization.js";
import { installReplApi } from "./repl.js";
import {
  createFlutterBurpModule,
  type FlutterBurpModuleConfig
} from "./flutter/index.js";
import {
  attachNativeAddress,
  findJniFunctions,
  listAppNativeModules,
  listNativeFunctions,
  listNativeModules,
  printNativeFunctions,
  printNativeModules,
  searchNativeFunctions
} from "./native/index.js";

export interface SimpleLoggingOptions extends LoggerOptions {
  enabled?: boolean;
}

export interface SimpleAgentOptions {
  name?: string;
  logging?: boolean | SimpleLoggingOptions;
  analyzer?: boolean | PassiveAnalysisConfig;
  detectionHooks?: boolean | DetectionHooksConfig;
  fileIo?: boolean | FileIoMonitorConfig;
  certRepinning?: false | AndroidCertRepinningConfig;
  sslPinningBypass?: false | AndroidSslPinningBypassConfig;
  rootBypass?: false | AndroidRootBypassConfig;
  iosSslPinningBypass?: false | IosSslPinningBypassConfig;
  iosJailbreakBypass?: false | IosJailbreakBypassConfig;
  flutterBurp?: false | FlutterBurpModuleConfig;
  runtime?: Record<string, unknown>;
}

export interface SimpleAgent {
  context: AgentContext;
  logger: Logger;
  createLogger(namespace: string): Logger;
  getState(): JsonValue;
  stop(): JsonValue;
}

export interface SimpleApi {
  readonly Java: typeof Java;
  readonly ObjC: typeof ObjC;
  start(options?: SimpleAgentOptions): SimpleAgent;
  createLogger(namespace: string): Logger;
  getState(): JsonValue | null;
  stop(): JsonValue | null;
  isStarted(): boolean;
  readonly listNativeModules: typeof listNativeModules;
  readonly listAppNativeModules: typeof listAppNativeModules;
  readonly printNativeModules: typeof printNativeModules;
  readonly listNativeFunctions: typeof listNativeFunctions;
  readonly printNativeFunctions: typeof printNativeFunctions;
  readonly findJniFunctions: typeof findJniFunctions;
  readonly searchNativeFunctions: typeof searchNativeFunctions;
  readonly attachNativeAddress: typeof attachNativeAddress;
  readonly monitorJniRegistrations: typeof monitorJniRegistrations;
  readonly getIosAppInfo: typeof getIosAppInfo;
  readonly listObjCClasses: typeof listObjCClasses;
  readonly listObjCMethods: typeof listObjCMethods;
}

export function startSimpleAgent(options: SimpleAgentOptions = {}): SimpleAgent {
  const logging = resolveLoggingOptions(options.logging);
  const analyzer = resolveComponent(options.analyzer, false);
  const detectionHooks = resolveComponent(options.detectionHooks, false);
  const fileIo = resolveComponent(options.fileIo, false);
  const certRepinning = options.certRepinning === false || options.certRepinning === undefined
    ? { ...defaultCertRepinningConfig, enabled: false }
    : {
        ...defaultCertRepinningConfig,
        ...options.certRepinning,
        enabled: options.certRepinning.enabled ?? true
      };
  const sslPinningBypass = options.sslPinningBypass === false || options.sslPinningBypass === undefined
    ? { ...defaultSslPinningBypassConfig, enabled: false }
    : {
        ...defaultSslPinningBypassConfig,
        ...options.sslPinningBypass,
        enabled: options.sslPinningBypass.enabled ?? true
      };
  const rootBypass = options.rootBypass === false || options.rootBypass === undefined
    ? { ...defaultRootBypassConfig, enabled: false }
    : {
        ...defaultRootBypassConfig,
        ...options.rootBypass,
        enabled: options.rootBypass.enabled ?? true
      };
  const iosSslPinningBypass = resolveOptionalModule(options.iosSslPinningBypass, defaultIosSslPinningBypassConfig);
  const iosJailbreakBypass = resolveOptionalModule(options.iosJailbreakBypass, defaultIosJailbreakBypassConfig);
  const flutterBurp = options.flutterBurp === false || options.flutterBurp === undefined
    ? { ...defaultFlutterBurpConfig, enabled: false }
    : {
        ...defaultFlutterBurpConfig,
        ...options.flutterBurp,
        enabled: options.flutterBurp.enabled ?? true
      };

  configureLogger({
    level: logging.level,
    mirrorToHost: logging.enabled && logging.mirrorToHost,
    includeTimestamp: logging.includeTimestamp,
    includeConsole: logging.enabled && logging.includeConsole,
    color: logging.color,
    metadataFormat: logging.metadataFormat
  });

  const context = runAgent({
    name: options.name ?? "f-kit-simple",
    logLevel: logging.level,
    mirrorLogsToHost: logging.enabled && logging.mirrorToHost,
    runtime: {
      mode: "simple-javascript",
      ...options.runtime
    }
  }, [
    createPassiveAnalysisModule(analyzer),
    createDetectionHooksModule(detectionHooks),
    createFileIoMonitorModule(fileIo),
    createAndroidRootBypassModule(rootBypass),
    createAndroidCertRepinningModule(certRepinning),
    createAndroidSslPinningBypassModule(sslPinningBypass),
    createIosJailbreakBypassModule(iosJailbreakBypass),
    createIosSslPinningBypassModule(iosSslPinningBypass),
    createFlutterBurpModule(flutterBurp)
  ]);
  if (certRepinning.enabled && sslPinningBypass.enabled) {
    context.logger.warn(
      "certRepinning and sslPinningBypass both replace SSLContext.init; enable only one TLS strategy"
    );
  }
  installReplApi(context);

  return {
    context,
    logger: context.logger,
    createLogger(namespace) {
      return createLogger(`${context.config.name}:${namespace}`);
    },
    getState() {
      return context.getState();
    },
    stop() {
      return context.stop();
    }
  };
}

const defaultCertRepinningConfig: AndroidCertRepinningConfig = {
  enabled: false,
  certificatePath: "/data/local/tmp/cert-der.crt",
  delayMs: 0,
  certificateAlias: "ca"
};

const defaultSslPinningBypassConfig: AndroidSslPinningBypassConfig = {
  enabled: false,
  delayMs: 0,
  trustAllSslContext: true,
  libraryHooks: true,
  webViewHooks: true,
  dynamicFallback: false
};

const defaultRootBypassConfig: AndroidRootBypassConfig = {
  enabled: false,
  delayMs: 0,
  javaHooks: true,
  hotJavaHooks: false,
  nativeHooks: true
};

const defaultIosSslPinningBypassConfig: IosSslPinningBypassConfig = {
  enabled: false,
  delayMs: 0,
  secTrustHooks: true,
  boringSslHooks: true,
  delegateHooks: true,
  libraryHooks: true
};

const defaultIosJailbreakBypassConfig: IosJailbreakBypassConfig = {
  enabled: false,
  delayMs: 0,
  nativeHooks: true,
  hotNativeHooks: false,
  forkHook: true,
  dyldHooks: true,
  objcHooks: true
};

const defaultFlutterBurpConfig: FlutterBurpModuleConfig = {
  enabled: false,
  burpHost: "127.0.0.1",
  burpPort: 8080,
  targets: []
};

export function createSimpleApi(): SimpleApi {
  let activeAgent: SimpleAgent | null = null;

  return {
    Java,
    ObjC,
    getIosAppInfo,
    listObjCClasses,
    listObjCMethods,
    listNativeModules,
    listAppNativeModules,
    printNativeModules,
    listNativeFunctions,
    printNativeFunctions,
    findJniFunctions,
    searchNativeFunctions,
    attachNativeAddress,
    monitorJniRegistrations,
    start(options = {}) {
      if (activeAgent !== null) {
        throw new Error("FridaKit.start() has already been called; call FridaKit.stop() before starting again");
      }

      const agent = startSimpleAgent(options);
      const managedAgent: SimpleAgent = {
        ...agent,
        stop() {
          const state = agent.stop();
          if (activeAgent === managedAgent) {
            activeAgent = null;
          }
          return state;
        }
      };
      activeAgent = managedAgent;
      return managedAgent;
    },
    createLogger(namespace) {
      return activeAgent?.createLogger(namespace) ?? createLogger(namespace);
    },
    getState() {
      return activeAgent?.getState() ?? null;
    },
    stop() {
      if (activeAgent === null) {
        return null;
      }
      return activeAgent.stop();
    },
    isStarted() {
      return activeAgent !== null;
    }
  };
}

function resolveLoggingOptions(
  options: boolean | SimpleLoggingOptions | undefined
): Required<SimpleLoggingOptions> {
  const overrides = typeof options === "object" ? options : {};
  const enabled = typeof options === "boolean" ? options : (overrides.enabled ?? true);

  return {
    enabled,
    level: overrides.level ?? LogLevel.Info,
    mirrorToHost: overrides.mirrorToHost ?? false,
    includeTimestamp: overrides.includeTimestamp ?? true,
    includeConsole: overrides.includeConsole ?? true,
    color: overrides.color ?? true,
    metadataFormat: overrides.metadataFormat ?? "pretty"
  };
}

/** `false`/`undefined` keep the module disabled; an object enables it unless it says `enabled: false`. */
function resolveOptionalModule<T extends { enabled?: boolean }>(
  options: false | T | undefined,
  defaults: T
): T & { enabled: boolean } {
  if (options === false || options === undefined) {
    return { ...defaults, enabled: false };
  }
  return { ...defaults, ...options, enabled: options.enabled ?? true };
}

function resolveComponent<T extends { enabled?: boolean }>(
  options: boolean | T | undefined,
  defaultEnabled: boolean
): T & { enabled: boolean } {
  if (typeof options === "boolean") {
    return { enabled: options } as T & { enabled: boolean };
  }

  if (options === undefined) {
    return { enabled: defaultEnabled } as T & { enabled: boolean };
  }

  return {
    ...options,
    enabled: options.enabled ?? true
  };
}
