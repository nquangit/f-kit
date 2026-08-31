import {
  createDetectionHooksModule,
  createPassiveAnalysisModule,
  type DetectionHooksConfig,
  type PassiveAnalysisConfig
} from "./analyze/index.js";
import { Java } from "./android/index.js";
import { runAgent, type AgentContext } from "./core/agent.js";
import {
  configureLogger,
  createLogger,
  LogLevel,
  type Logger,
  type LoggerOptions
} from "./core/logger.js";
import type { JsonValue } from "./core/serialization.js";

export interface SimpleLoggingOptions extends LoggerOptions {
  enabled?: boolean;
}

export interface SimpleAgentOptions {
  name?: string;
  logging?: boolean | SimpleLoggingOptions;
  analyzer?: boolean | PassiveAnalysisConfig;
  detectionHooks?: boolean | DetectionHooksConfig;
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
  start(options?: SimpleAgentOptions): SimpleAgent;
  createLogger(namespace: string): Logger;
  getState(): JsonValue | null;
  stop(): JsonValue | null;
  isStarted(): boolean;
}

export function startSimpleAgent(options: SimpleAgentOptions = {}): SimpleAgent {
  const logging = resolveLoggingOptions(options.logging);
  const analyzer = resolveComponent(options.analyzer, false);
  const detectionHooks = resolveComponent(options.detectionHooks, false);

  configureLogger({
    level: logging.level,
    mirrorToHost: logging.enabled && logging.mirrorToHost,
    includeTimestamp: logging.includeTimestamp,
    includeConsole: logging.enabled && logging.includeConsole,
    color: logging.color,
    metadataFormat: logging.metadataFormat
  });

  const context = runAgent({
    name: options.name ?? "cinna-frida-kit-simple",
    logLevel: logging.level,
    mirrorLogsToHost: logging.enabled && logging.mirrorToHost,
    runtime: {
      mode: "simple-javascript",
      ...options.runtime
    }
  }, [
    createPassiveAnalysisModule(analyzer),
    createDetectionHooksModule(detectionHooks)
  ]);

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

export function createSimpleApi(): SimpleApi {
  let activeAgent: SimpleAgent | null = null;

  return {
    Java,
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
