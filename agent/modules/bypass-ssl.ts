import {
  Java,
  installJavaMethodHook,
  startFlutterBurp,
  withJava,
  type AgentModule,
  type FlutterBurpTarget,
  type JavaMethodHookHandle,
  type Logger
} from "../../src/index.js";

export interface BypassSslConfig {
  enabled: boolean;
  flutterBurp?: FlutterBurpBypassConfig;
  securityDetector?: SecurityDetectorBypassConfig;
}

export interface FlutterBurpBypassConfig {
  enabled: boolean;
  burpHost: string;
  burpPort: number;
  targets: FlutterBurpTarget[];
}

export interface SecurityDetectorBypassConfig {
  enabled: boolean;
  className: string;
  methodName: string;
  returnClassName: string;
}

export function createBypassSslModule(config: BypassSslConfig): AgentModule {
  return {
    name: "bypass-ssl",
    enabled: config.enabled,
    setup(context) {
      const listeners: InvocationListener[] = [];
      const javaHooks: JavaMethodHookHandle[] = [];
      let stopped = false;

      if (config.flutterBurp?.enabled === true) {
        try {
          listeners.push(...startFlutterBurp({
            burpHost: config.flutterBurp.burpHost,
            burpPort: config.flutterBurp.burpPort,
            targets: config.flutterBurp.targets,
            logger: context.logger
          }));
          context.logger.info("Flutter Burp redirect installed");
        } catch (error) {
          context.logger.error("failed to install Flutter Burp redirect", error);
        }
      }

      const securityDetectorConfig = config.securityDetector;
      if (securityDetectorConfig?.enabled === true) {
        withJava(() => {
          if (stopped) {
            context.logger.debug("security detector setup skipped after stop");
            return;
          }

          const hook = installSecurityDetectorBypass(securityDetectorConfig, context.logger);
          if (hook !== null) {
            javaHooks.push(hook);
          }
        }, { logger: context.logger });
      }

      return () => {
        stopped = true;
        const javaHookCount = javaHooks.length;
        for (const listener of listeners) {
          listener.detach();
        }

        if (javaHooks.length > 0) {
          withJava(() => {
            while (javaHooks.length > 0) {
              javaHooks.pop()?.detach();
            }
          }, { logger: context.logger, now: true });
        }

        context.logger.info("bypass SSL module detached", {
          listeners: listeners.length,
          javaHooks: javaHookCount
        });
      };
    }
  };
}

function installSecurityDetectorBypass(
  config: SecurityDetectorBypassConfig,
  logger: Logger
): JavaMethodHookHandle | null {
  const returnClass = Java.use(config.returnClassName);
  const hook = installJavaMethodHook({
    className: config.className,
    methodName: config.methodName,
    logger,
    implementation() {
      logger.debug("security detector method intercepted", {
        className: config.className,
        methodName: config.methodName,
        returnClassName: config.returnClassName
      });
      return returnClass.$new();
    }
  });

  if (hook !== null) {
    logger.info("security detector bypass installed", {
      className: config.className,
      methodName: config.methodName,
      returnClassName: config.returnClassName
    });
  }

  return hook;
}

