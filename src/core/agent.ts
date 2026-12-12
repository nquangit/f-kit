import { getRuntimeInfo, resolveAgentConfig, type AgentConfig } from "./config.js";
import { createLogger, configureLogger, type Logger } from "./logger.js";
import { createRpcState, registerRpcExports, type RpcState } from "./rpc.js";
import { serializeValue, type JsonValue } from "./serialization.js";

export type AgentTeardown = () => void;

export interface AgentContext {
  config: Required<AgentConfig>;
  logger: Logger;
  state: RpcState;
  addTeardown(teardown: AgentTeardown): void;
  getState(): JsonValue;
  setState(key: string, value: unknown): void;
  stop(): JsonValue;
}

export interface AgentModule {
  name: string;
  enabled?: boolean;
  setup(context: AgentContext): void | AgentTeardown;
}

export function runAgent(config: AgentConfig = {}, modules: AgentModule[] = []): AgentContext {
  const resolvedConfig = resolveAgentConfig(config);
  configureLogger({
    level: resolvedConfig.logLevel,
    mirrorToHost: resolvedConfig.mirrorLogsToHost
  });

  const logger = createLogger(resolvedConfig.name);
  const teardowns: AgentTeardown[] = [];
  let stopped = false;
  const state = createRpcState(resolvedConfig.name, {
    runtime: {
      ...resolvedConfig.runtime,
      frida: getRuntimeInfo()
    },
    modules: []
  });

  const context: AgentContext = {
    config: resolvedConfig,
    logger,
    state,
    addTeardown(teardown) {
      if (stopped) {
        // Hooks started after stop() (e.g. from $fk) would otherwise never be removed.
        teardown();
        return;
      }
      teardowns.push(teardown);
    },
    getState() {
      return serializeValue(state);
    },
    setState(key, value) {
      state.values[key] = value;
    },
    stop() {
      if (stopped) {
        return context.getState();
      }

      stopped = true;
      logger.info("running agent teardowns", { count: teardowns.length });
      while (teardowns.length > 0) {
        const teardown = teardowns.pop();
        try {
          teardown?.();
        } catch (error) {
          logger.error("agent teardown failed", error);
        }
      }
      state.values.stopped = true;
      return context.getState();
    }
  };

  registerRpcExports({
    unload() {
      return context.stop();
    },
    // Frida calls rpc.exports.dispose right before the script is unloaded (Ctrl-C, detach).
    dispose() {
      context.stop();
    }
  }, state);

  logger.info("agent starting", state.values.runtime);

  for (const module of modules) {
    if (module.enabled === false) {
      logger.debug("module skipped", { module: module.name });
      continue;
    }

    const moduleLogger = createLogger(`${resolvedConfig.name}:${module.name}`);
    try {
      moduleLogger.debug("module setup starting");
      const teardown = module.setup({
        ...context,
        logger: moduleLogger
      });

      if (typeof teardown === "function") {
        teardowns.push(teardown);
      }

      const loadedModules = state.values.modules;
      if (Array.isArray(loadedModules)) {
        loadedModules.push(module.name);
      }
      moduleLogger.info("module ready");
    } catch (error) {
      moduleLogger.error("module setup failed", error);
    }
  }

  logger.info("agent ready", context.getState());
  return context;
}
