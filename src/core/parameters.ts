import type { Logger } from "./logger.js";

export type AgentParameters = Record<string, unknown>;

interface AgentParameterSnapshot {
  stage: string;
  parameters: AgentParameters;
}

let agentParameters: AgentParameters = {};
let agentStage: string | null = null;

export function getAgentParameters(): AgentParameters {
  return agentParameters;
}

export function getAgentStage(): string | null {
  return agentStage;
}

export function initializeAgentParameters(stage: unknown, parameters: unknown): AgentParameterSnapshot {
  if (typeof stage !== "string") {
    throw new Error("Agent stage must be a string");
  }
  // Hosts that pass no parameters (null/undefined) get {}; anything else non-object is a caller bug.
  if (parameters !== undefined && parameters !== null && !isRecord(parameters)) {
    throw new Error("Agent parameters must be an object");
  }

  agentStage = stage;
  agentParameters = isRecord(parameters) ? { ...parameters } : {};
  return { stage, parameters: agentParameters };
}

export function mergeParameters<T>(
  defaults: T,
  parameters: unknown,
  logger?: Pick<Logger, "warn">
): T {
  if (parameters === undefined) {
    return defaults;
  }
  return mergeValue(defaults, parameters, "", logger) as T;
}

function mergeValue(
  defaultValue: unknown,
  parameterValue: unknown,
  path: string,
  logger?: Pick<Logger, "warn">
): unknown {
  if (Array.isArray(defaultValue)) {
    if (Array.isArray(parameterValue)) {
      return [...parameterValue];
    }
    warnTypeMismatch(path, defaultValue, parameterValue, logger);
    return defaultValue;
  }

  if (isRecord(defaultValue)) {
    if (!isRecord(parameterValue)) {
      warnTypeMismatch(path, defaultValue, parameterValue, logger);
      return defaultValue;
    }

    const result: Record<string, unknown> = { ...defaultValue };
    for (const [key, value] of Object.entries(parameterValue)) {
      const keyPath = path.length === 0 ? key : `${path}.${key}`;
      if (!Object.hasOwn(defaultValue, key)) {
        logger?.warn("unknown agent parameter ignored", { key: keyPath });
        continue;
      }
      result[key] = mergeValue(defaultValue[key], value, keyPath, logger);
    }
    return result;
  }

  if (typeof defaultValue !== typeof parameterValue || parameterValue === null) {
    warnTypeMismatch(path, defaultValue, parameterValue, logger);
    return defaultValue;
  }
  return parameterValue;
}

function warnTypeMismatch(
  path: string,
  defaultValue: unknown,
  parameterValue: unknown,
  logger?: Pick<Logger, "warn">
): void {
  logger?.warn("agent parameter type mismatch; using default", {
    key: path || "<root>",
    expected: valueType(defaultValue),
    received: valueType(parameterValue)
  });
}

function valueType(value: unknown): string {
  if (Array.isArray(value)) {
    return "array";
  }
  if (value === null) {
    return "null";
  }
  return typeof value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
