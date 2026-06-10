import Java from "frida-java-bridge";
import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";

export { Java };

export type JavaClassWrapper = Record<string, unknown>;
export type JavaMethodImplementation = (this: unknown, ...args: unknown[]) => unknown;

export interface WithJavaOptions {
  logger?: Logger;
  now?: boolean;
}

export interface HookJavaMethodOptions {
  className: string;
  methodName: string;
  overload?: string[];
  implementation: JavaMethodImplementation;
  logger?: Logger;
}

interface JavaMethodOverload {
  implementation: JavaMethodImplementation;
}

interface JavaMethodDispatcher {
  implementation?: JavaMethodImplementation;
  overload?: (...types: string[]) => JavaMethodOverload;
}

export function withJava<T>(fn: () => T, options: WithJavaOptions = {}): void {
  const logger = options.logger ?? createLogger("android.java");

  if (!Java.available) {
    logger.warn("Java VM is not available in this process");
    return;
  }

  const run = () => {
    try {
      fn();
    } catch (error) {
      logger.error("Java callback failed", serializeError(error));
    }
  };

  if (options.now && typeof Java.performNow === "function") {
    Java.performNow(run);
    return;
  }

  Java.perform(run);
}

export function useJavaClass<T extends JavaClassWrapper = JavaClassWrapper>(
  className: string,
  logger: Logger = createLogger("android.java")
): T | null {
  try {
    const klass = Java.use(className) as unknown as T;
    logger.debug("Java class resolved", { className });
    return klass;
  } catch (error) {
    logger.error("failed to resolve Java class", { className, error: serializeError(error) });
    return null;
  }
}

export function hookJavaMethod(options: HookJavaMethodOptions): boolean {
  const logger = options.logger ?? createLogger("android.hook");
  const klass = useJavaClass(options.className, logger);
  if (klass === null) {
    return false;
  }

  const dispatcher = klass[options.methodName] as JavaMethodDispatcher | undefined;
  if (dispatcher === undefined) {
    logger.error("Java method not found", {
      className: options.className,
      methodName: options.methodName
    });
    return false;
  }

  try {
    if (options.overload !== undefined) {
      if (typeof dispatcher.overload !== "function") {
        logger.error("Java method has no overload selector", {
          className: options.className,
          methodName: options.methodName
        });
        return false;
      }
      dispatcher.overload(...options.overload).implementation = options.implementation;
    } else {
      dispatcher.implementation = options.implementation;
    }

    logger.info("Java method hooked", {
      className: options.className,
      methodName: options.methodName,
      overload: options.overload ?? null
    });
    return true;
  } catch (error) {
    logger.error("failed to hook Java method", {
      className: options.className,
      methodName: options.methodName,
      error: serializeError(error)
    });
    return false;
  }
}



