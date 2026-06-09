import type { Logger } from "./logger.js";
import { serializeError } from "./serialization.js";

export function safeCall<T>(
  label: string,
  action: () => T,
  logger?: Logger
): T | null {
  try {
    return action();
  } catch (error) {
    logger?.error(`${label} failed`, serializeError(error));
    return null;
  }
}

export function requireValue<T>(
  value: T | null | undefined,
  message: string
): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

export function isFridaRuntimeAvailable(): boolean {
  return typeof Process !== "undefined"
    && typeof Interceptor !== "undefined"
    && typeof Module !== "undefined";
}
