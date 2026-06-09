import {
  attachExport,
  createLogger,
  safeReadUtf8
} from "../src/index.js";

export interface NativeExportHookExampleOptions {
  moduleName: string | null;
  exportName: string;
}

export function installNativeExportHookExample(options: NativeExportHookExampleOptions): void {
  const logger = createLogger("example.native-export-hook");

  attachExport(options.moduleName, options.exportName, {
    onEnter(args) {
      logger.debug("native export entered", {
        exportName: options.exportName,
        firstArgUtf8: safeReadUtf8(args[0], undefined, logger)
      });
    }
  }, { logger });
}
