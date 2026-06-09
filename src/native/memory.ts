import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";

export interface SafeHexdumpOptions {
  ansi?: boolean;
  header?: boolean;
  offset?: number;
}

export function safeReadUtf8(
  address: NativePointer | null | undefined,
  length?: number,
  logger: Logger = createLogger("native.memory")
): string | null {
  if (address === null || address === undefined || address.isNull()) {
    return null;
  }

  try {
    return length === undefined
      ? address.readUtf8String()
      : address.readUtf8String(length);
  } catch (error) {
    logger.warn("failed to read UTF-8 string", { address, length: length ?? null, error: serializeError(error) });
    return null;
  }
}

export function safeHexdump(
  address: NativePointer | null | undefined,
  length: number,
  options: SafeHexdumpOptions = {},
  logger: Logger = createLogger("native.memory")
): string | null {
  if (address === null || address === undefined || address.isNull()) {
    return null;
  }

  try {
    return hexdump(address, {
      ...options,
      length
    });
  } catch (error) {
    logger.warn("failed to hexdump memory", { address, length, error: serializeError(error) });
    return null;
  }
}
