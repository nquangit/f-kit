import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";

export function findModule(name: string, logger: Logger = createLogger("native.module")): Module | null {
  try {
    const module = Process.getModuleByName(name);
    logger.debug("module resolved", {
      name,
      base: module.base,
      size: module.size,
      path: module.path
    });
    return module;
  } catch (error) {
    logger.warn("module not found", { name, error: serializeError(error) });
    return null;
  }
}

export function findExport(
  moduleName: string | null,
  exportName: string,
  logger: Logger = createLogger("native.export")
): NativePointer | null {
  try {
    const address = moduleName === null
      ? Module.getGlobalExportByName(exportName)
      : Process.getModuleByName(moduleName).getExportByName(exportName);

    logger.debug("export resolved", {
      moduleName,
      exportName,
      address
    });
    return address;
  } catch (error) {
    logger.warn("export not found", {
      moduleName,
      exportName,
      error: serializeError(error)
    });
    return null;
  }
}
