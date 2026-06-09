import Java from "frida-java-bridge";
import {
  startFlutterBurp,
  withJava,
  type AgentModule,
  type FlutterBurpTarget,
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

      if (config.securityDetector?.enabled === true) {
        installSecurityDetectorBypass(config.securityDetector, context.logger);
      }

      return () => {
        for (const listener of listeners) {
          listener.detach();
        }
        context.logger.info("bypass SSL module detached", { listeners: listeners.length });
      };
    }
  };
}

function installSecurityDetectorBypass(
  config: SecurityDetectorBypassConfig,
  logger: Logger
): void {
  withJava(() => {
    const detectorClass = Java.use(config.className);
    const returnClass = Java.use(config.returnClassName);
    const method = detectorClass[config.methodName];

    if (method === undefined || method === null) {
      logger.error("security detector method not found", {
        className: config.className,
        methodName: config.methodName
      });
      return;
    }

    method.implementation = function () {
      logger.debug("security detector method intercepted", {
        className: config.className,
        methodName: config.methodName,
        returnClassName: config.returnClassName
      });
      return returnClass.$new();
    };

    logger.info("security detector bypass installed", {
      className: config.className,
      methodName: config.methodName,
      returnClassName: config.returnClassName
    });
  }, { logger });
}
