import { Java, withJava } from "../android/java.js";
import type { AgentContext, AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import type { DetectionHooksConfig } from "./types.js";

type JavaObject = Record<string, unknown>;

interface JavaOverload {
  argumentTypes?: Array<{ className?: string; name?: string }>;
  returnType?: { className?: string; name?: string };
  implementation?: (this: unknown, ...args: unknown[]) => unknown;
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaMethodDispatcher {
  overloads?: JavaOverload[];
  implementation?: (this: unknown, ...args: unknown[]) => unknown;
  call?(thisArg: unknown, ...args: unknown[]): unknown;
}

interface HookCallEvent {
  className: string;
  methodName: string;
  overload: string;
  thisValue: unknown;
  args: unknown[];
  result: unknown;
}

const defaultDetectionHooksConfig: Required<DetectionHooksConfig> = {
  enabled: false,
  root: true,
  debugger: true,
  ssl: true
};

const rootIndicatorPattern = /\/su$|\bsu\b|magisk|zygisk|busybox|superuser|supersu|xposed|rootbeer/i;

export function createDetectionHooksModule(config: DetectionHooksConfig = {}): AgentModule {
  const resolved = resolveDetectionHooksConfig(config);

  return {
    name: "detection-hooks",
    enabled: resolved.enabled,
    setup(context: AgentContext) {
      withJava(() => {
        let installed = 0;

        if (resolved.root) {
          installed += installRootObservationHooks(context.logger);
        }

        if (resolved.debugger) {
          installed += installDebuggerObservationHooks(context.logger);
        }

        if (resolved.ssl) {
          installed += installSslObservationHooks(context.logger);
        }

        context.logger.info("detection hooks installed", {
          installed,
          root: resolved.root,
          debugger: resolved.debugger,
          ssl: resolved.ssl,
          behavior: "observe-and-call-original"
        });
      }, { logger: context.logger });
    }
  };
}

function resolveDetectionHooksConfig(config: DetectionHooksConfig): Required<DetectionHooksConfig> {
  return {
    ...defaultDetectionHooksConfig,
    ...config
  };
}

function installRootObservationHooks(logger: Logger): number {
  let installed = 0;

  installed += hookJavaMethodGroup("java.io.File", "exists", logger, event => {
    const path = safeToString(callJava(event.thisValue, "getAbsolutePath"));
    if (path !== null && rootIndicatorPattern.test(path)) {
      logger.warn("root file existence checked", {
        path,
        result: event.result
      });
    }
  });

  installed += hookJavaMethodGroup("java.lang.Runtime", "exec", logger, event => {
    logger.warn("process execution requested", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("java.lang.ProcessBuilder", "start", logger, event => {
    logger.warn("process builder started", {
      command: safeToString(callJava(event.thisValue, "command")),
      result: safeToString(event.result)
    });
  });

  return installed;
}

function installDebuggerObservationHooks(logger: Logger): number {
  let installed = 0;

  installed += hookJavaMethodGroup("android.os.Debug", "isDebuggerConnected", logger, event => {
    logger.warn("debugger check observed", {
      api: `${event.className}.${event.methodName}`,
      result: event.result
    });
  });

  installed += hookJavaMethodGroup("android.os.Debug", "waitingForDebugger", logger, event => {
    logger.warn("debugger wait check observed", {
      api: `${event.className}.${event.methodName}`,
      result: event.result
    });
  });

  return installed;
}

function installSslObservationHooks(logger: Logger): number {
  let installed = 0;

  installed += hookJavaMethodGroup("javax.net.ssl.SSLContext", "init", logger, event => {
    logger.warn("SSLContext.init observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setDefaultHostnameVerifier", logger, event => {
    logger.warn("default hostname verifier changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setHostnameVerifier", logger, event => {
    logger.warn("hostname verifier changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setDefaultSSLSocketFactory", logger, event => {
    logger.warn("default SSL socket factory changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setSSLSocketFactory", logger, event => {
    logger.warn("SSL socket factory changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("okhttp3.CertificatePinner", "check", logger, event => {
    logger.warn("OkHttp certificate pin check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("okhttp3.CertificatePinner", "check$okhttp", logger, event => {
    logger.warn("OkHttp certificate pin check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("com.android.org.conscrypt.TrustManagerImpl", "checkServerTrusted", logger, event => {
    logger.warn("Conscrypt trust check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.X509TrustManager", "checkServerTrusted", logger, event => {
    logger.warn("X509 trust check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  return installed;
}

function hookJavaMethodGroup(
  className: string,
  methodName: string,
  logger: Logger,
  onCall: (event: HookCallEvent) => void
): number {
  try {
    const klass = Java.use(className) as JavaObject;
    const dispatcher = klass[methodName] as JavaMethodDispatcher | undefined;
    if (dispatcher === undefined || dispatcher === null) {
      logger.debug("optional detection hook method unavailable", { className, methodName });
      return 0;
    }

    const overloads = dispatcher.overloads ?? [dispatcher as JavaOverload];
    let installed = 0;

    for (const overload of overloads) {
      const signature = formatOverloadSignature(overload);
      overload.implementation = function (this: unknown, ...args: unknown[]) {
        const result = overload.call(this, ...args);
        try {
          onCall({
            className,
            methodName,
            overload: signature,
            thisValue: this,
            args,
            result
          });
        } catch (error) {
          logger.debug("detection hook logger failed", {
            className,
            methodName,
            error: serializeError(error)
          });
        }
        return result;
      };
      installed += 1;
    }

    logger.info("optional detection hook installed", { className, methodName, overloads: installed });
    return installed;
  } catch (error) {
    logger.debug("optional detection hook unavailable", {
      className,
      methodName,
      error: serializeError(error)
    });
    return 0;
  }
}

function formatOverloadSignature(overload: JavaOverload): string {
  const args = overload.argumentTypes
    ?.map(type => type.className ?? type.name ?? "unknown")
    .join(", ") ?? "";
  const returnType = overload.returnType?.className ?? overload.returnType?.name ?? "unknown";
  return `(${args}) => ${returnType}`;
}

function callJava(target: unknown, methodName: string, ...args: unknown[]): unknown {
  if (target === null || target === undefined) {
    return null;
  }

  const method = (target as JavaObject)[methodName];
  if (typeof method !== "function") {
    return null;
  }

  return method.apply(target, args);
}

function safeToString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  try {
    return String(value);
  } catch {
    return "[unprintable]";
  }
}
