import { configureLogger, getLoggerOptions, type LogLevelName } from "./logger.js";
import { initializeAgentParameters } from "./parameters.js";
import { serializeValue, type JsonValue } from "./serialization.js";

export type RpcHandler = (...args: unknown[]) => unknown;
export type RpcExportMap = Record<string, RpcHandler>;

export interface RpcState {
  name: string;
  startedAt: string;
  values: Record<string, unknown>;
}

export function createRpcState(name: string, values: Record<string, unknown> = {}): RpcState {
  return {
    name,
    startedAt: new Date().toISOString(),
    values
  };
}

export function registerRpcExports(
  extraExports: RpcExportMap = {},
  state: RpcState = createRpcState("cinna-frida-kit")
): RpcExportMap {
  const defaults: RpcExportMap = {
    init(stage: unknown, parameters: unknown) {
      initializeAgentParameters(stage, parameters);
    },
    ping() {
      return {
        ok: true,
        name: state.name,
        time: new Date().toISOString()
      };
    },
    getState() {
      return serializeValue({
        ...state,
        logLevel: getLoggerOptions().level
      });
    },
    getStateValue(key: unknown) {
      if (typeof key !== "string") {
        throw new Error("State key must be a string");
      }
      return serializeValue(state.values[key] ?? null);
    },
    setLogLevel(level: unknown) {
      if (!isLogLevelName(level)) {
        throw new Error(`Unsupported log level: ${String(level)}`);
      }
      configureLogger({ level });
      state.values.logLevel = level;
      return defaults.getState() as JsonValue;
    }
  };

  const merged = {
    ...defaults,
    ...extraExports
  };

  rpc.exports = merged;
  return merged;
}

function isLogLevelName(value: unknown): value is LogLevelName {
  return value === "trace"
    || value === "debug"
    || value === "info"
    || value === "warn"
    || value === "error";
}
