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

export interface JavaMethodHookHandle {
  className: string;
  methodName: string;
  overload: string[] | null;
  detach(): void;
  isAttached(): boolean;
}

interface JavaMethodOverload {
  implementation: JavaMethodImplementation | null;
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaMethodDispatcher {
  implementation?: JavaMethodImplementation | null;
  overload?: (...types: string[]) => JavaMethodOverload;
  call?(thisArg: unknown, ...args: unknown[]): unknown;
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
  return installJavaMethodHook(options) !== null;
}

export function installJavaMethodHook(
  options: HookJavaMethodOptions
): JavaMethodHookHandle | null {
  const logger = options.logger ?? createLogger("android.hook");
  const klass = useJavaClass(options.className, logger);
  if (klass === null) {
    return null;
  }

  const dispatcher = klass[options.methodName] as JavaMethodDispatcher | undefined;
  if (dispatcher === undefined) {
    logger.error("Java method not found", {
      className: options.className,
      methodName: options.methodName
    });
    return null;
  }

  try {
    let target: JavaMethodOverload | JavaMethodDispatcher;
    if (options.overload !== undefined) {
      if (typeof dispatcher.overload !== "function") {
        logger.error("Java method has no overload selector", {
          className: options.className,
          methodName: options.methodName
        });
        return null;
      }
      target = dispatcher.overload(...options.overload);
    } else {
      target = dispatcher;
    }

    const previousImplementation = target.implementation ?? null;
    let enabled = true;
    let restorePending = true;
    const installedImplementation: JavaMethodImplementation = function (
      this: unknown,
      ...args: unknown[]
    ) {
      if (enabled) {
        return options.implementation.apply(this, args);
      }

      if (previousImplementation !== null) {
        return previousImplementation.apply(this, args);
      }

      if (typeof target.call === "function") {
        return target.call(this, ...args);
      }

      throw new Error("Unable to call the original Java method after hook detachment");
    };
    target.implementation = installedImplementation;
    const ownedImplementation = target.implementation;
    if (ownedImplementation === undefined || ownedImplementation === null) {
      throw new Error("Frida Java bridge did not retain the installed implementation");
    }

    logger.info("Java method hooked", {
      className: options.className,
      methodName: options.methodName,
      overload: options.overload ?? null
    });

    return {
      className: options.className,
      methodName: options.methodName,
      overload: options.overload ?? null,
      detach() {
        enabled = false;
        if (!restorePending) {
          return;
        }

        try {
          if (target.implementation !== ownedImplementation) {
            restorePending = false;
            logger.warn("Java method hook ownership changed; restore skipped", {
              className: options.className,
              methodName: options.methodName,
              overload: options.overload ?? null
            });
            return;
          }

          target.implementation = previousImplementation;
          restorePending = false;
          logger.info("Java method hook restored", {
            className: options.className,
            methodName: options.methodName,
            overload: options.overload ?? null
          });
        } catch (error) {
          logger.error("failed to restore Java method hook", {
            className: options.className,
            methodName: options.methodName,
            overload: options.overload ?? null,
            error: serializeError(error)
          });
          throw error;
        }
      },
      isAttached() {
        if (!enabled) {
          return false;
        }

        try {
          return target.implementation === ownedImplementation;
        } catch {
          return false;
        }
      }
    };
  } catch (error) {
    logger.error("failed to hook Java method", {
      className: options.className,
      methodName: options.methodName,
      error: serializeError(error)
    });
    return null;
  }
}



