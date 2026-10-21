import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { findExport } from "./modules.js";

export interface AttachExportOptions {
  logger?: Logger;
  required?: boolean;
}

export interface AttachAddressOptions extends AttachExportOptions {
  label?: string;
}

export function attachNativeAddress(
  address: NativePointer,
  callbacks: InvocationListenerCallbacks,
  options: AttachAddressOptions = {}
): InvocationListener | null {
  const logger = options.logger ?? createLogger("native.hook");
  try {
    const listener = Interceptor.attach(address, callbacks);
    logger.info("native address hooked", {
      label: options.label ?? null,
      address
    });
    return listener;
  } catch (error) {
    logger.error("failed to attach native address", {
      label: options.label ?? null,
      address,
      error: serializeError(error)
    });
    if (options.required) {
      throw error;
    }
    return null;
  }
}

export function attachExport(
  moduleName: string | null,
  exportName: string,
  callbacks: InvocationListenerCallbacks,
  options: AttachExportOptions = {}
): InvocationListener | null {
  const logger = options.logger ?? createLogger("native.hook");
  const address = findExport(moduleName, exportName, logger);

  if (address === null) {
    const message = `Unable to find export ${moduleName ?? "<global>"}!${exportName}`;
    if (options.required) {
      throw new Error(message);
    }
    logger.warn(message);
    return null;
  }

  try {
    const listener = Interceptor.attach(address, callbacks);
    logger.info("native export hooked", {
      moduleName,
      exportName,
      address
    });
    return listener;
  } catch (error) {
    logger.error("failed to attach native export", {
      moduleName,
      exportName,
      address,
      error: serializeError(error)
    });
    if (options.required) {
      throw error;
    }
    return null;
  }
}
