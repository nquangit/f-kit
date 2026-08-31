import { Java, withJava } from "../android/java.js";
import type { AgentContext, AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import type { DetectionHooksConfig } from "./types.js";

type JavaObject = Record<string, unknown>;
type JavaImplementation = (this: unknown, ...args: unknown[]) => unknown;

interface JavaOverload {
  argumentTypes?: Array<{ className?: string; name?: string }>;
  returnType?: { className?: string; name?: string };
  implementation?: JavaImplementation | null;
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaMethodDispatcher {
  overloads?: JavaOverload[];
  implementation?: JavaImplementation | null;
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

interface DetectionHookHandle {
  detach(): boolean;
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
      const hooks: DetectionHookHandle[] = [];
      let stopped = false;

      withJava(() => {
        if (stopped) {
          context.logger.debug("detection hook setup skipped after stop");
          return;
        }

        let installed = 0;

        if (resolved.root) {
          installed += installRootObservationHooks(context.logger, hooks);
        }

        if (resolved.debugger) {
          installed += installDebuggerObservationHooks(context.logger, hooks);
        }

        if (resolved.ssl) {
          installed += installSslObservationHooks(context.logger, hooks);
        }

        context.logger.info("detection hooks installed", {
          installed,
          root: resolved.root,
          debugger: resolved.debugger,
          ssl: resolved.ssl,
          behavior: "observe-and-call-original"
        });
      }, { logger: context.logger });

      return () => {
        stopped = true;
        if (hooks.length === 0) {
          context.logger.info("detection hooks stopped", { restored: 0, skipped: 0 });
          return;
        }

        withJava(() => {
          let restored = 0;
          let skipped = 0;

          while (hooks.length > 0) {
            const hook = hooks.pop();
            try {
              if (hook?.detach()) {
                restored += 1;
              } else {
                skipped += 1;
              }
            } catch (error) {
              skipped += 1;
              context.logger.error("failed to restore detection hook", serializeError(error));
            }
          }

          context.logger.info("detection hooks stopped", { restored, skipped });
        }, { logger: context.logger, now: true });
      };
    }
  };
}

function resolveDetectionHooksConfig(config: DetectionHooksConfig): Required<DetectionHooksConfig> {
  return {
    ...defaultDetectionHooksConfig,
    ...config
  };
}

function installRootObservationHooks(logger: Logger, hooks: DetectionHookHandle[]): number {
  let installed = 0;

  installed += hookJavaMethodGroup("java.io.File", "exists", logger, hooks, event => {
    const path = safeToString(callJava(event.thisValue, "getAbsolutePath"));
    if (path !== null && rootIndicatorPattern.test(path)) {
      logger.warn("root file existence checked", {
        path,
        result: event.result
      });
    }
  });

  installed += hookJavaMethodGroup("java.lang.Runtime", "exec", logger, hooks, event => {
    logger.warn("process execution requested", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("java.lang.ProcessBuilder", "start", logger, hooks, event => {
    logger.warn("process builder started", {
      command: safeToString(callJava(event.thisValue, "command")),
      result: safeToString(event.result)
    });
  });

  return installed;
}

function installDebuggerObservationHooks(logger: Logger, hooks: DetectionHookHandle[]): number {
  let installed = 0;

  installed += hookJavaMethodGroup("android.os.Debug", "isDebuggerConnected", logger, hooks, event => {
    logger.warn("debugger check observed", {
      api: `${event.className}.${event.methodName}`,
      result: event.result
    });
  });

  installed += hookJavaMethodGroup("android.os.Debug", "waitingForDebugger", logger, hooks, event => {
    logger.warn("debugger wait check observed", {
      api: `${event.className}.${event.methodName}`,
      result: event.result
    });
  });

  return installed;
}

function installSslObservationHooks(logger: Logger, hooks: DetectionHookHandle[]): number {
  let installed = 0;

  installed += hookJavaMethodGroup("javax.net.ssl.SSLContext", "init", logger, hooks, event => {
    logger.warn("SSLContext.init observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setDefaultHostnameVerifier", logger, hooks, event => {
    logger.warn("default hostname verifier changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setHostnameVerifier", logger, hooks, event => {
    logger.warn("hostname verifier changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setDefaultSSLSocketFactory", logger, hooks, event => {
    logger.warn("default SSL socket factory changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.HttpsURLConnection", "setSSLSocketFactory", logger, hooks, event => {
    logger.warn("SSL socket factory changed", { args: event.args.map(safeToString) });
  });

  installed += hookJavaMethodGroup("okhttp3.CertificatePinner", "check", logger, hooks, event => {
    logger.warn("OkHttp certificate pin check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("okhttp3.CertificatePinner", "check$okhttp", logger, hooks, event => {
    logger.warn("OkHttp certificate pin check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("com.android.org.conscrypt.TrustManagerImpl", "checkServerTrusted", logger, hooks, event => {
    logger.warn("Conscrypt trust check observed", {
      overload: event.overload,
      args: event.args.map(safeToString)
    });
  });

  installed += hookJavaMethodGroup("javax.net.ssl.X509TrustManager", "checkServerTrusted", logger, hooks, event => {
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
  hooks: DetectionHookHandle[],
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
      const previousImplementation = overload.implementation ?? null;
      let active = true;
      const installedImplementation: JavaImplementation = function (
        this: unknown,
        ...args: unknown[]
      ) {
        const result = previousImplementation === null
          ? overload.call(this, ...args)
          : previousImplementation.apply(this, args);
        if (active) {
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
        }
        return result;
      };
      overload.implementation = installedImplementation;
      const ownedImplementation = overload.implementation;
      if (ownedImplementation === undefined || ownedImplementation === null) {
        throw new Error("Frida Java bridge did not retain the detection hook implementation");
      }
      hooks.push({
        detach() {
          active = false;
          if (overload.implementation !== ownedImplementation) {
            return false;
          }
          overload.implementation = previousImplementation;
          return true;
        }
      });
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
