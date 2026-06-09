import {
  createLogger,
  hookJavaMethod,
  withJava,
  type JavaMethodImplementation
} from "../src/index.js";

export interface AndroidMethodHookExampleOptions {
  className: string;
  methodName: string;
  overload?: string[];
  implementation: JavaMethodImplementation;
}

export function installAndroidMethodHookExample(options: AndroidMethodHookExampleOptions): void {
  const logger = createLogger("example.android-method-hook");

  withJava(() => {
    hookJavaMethod({
      ...options,
      logger
    });
  }, { logger });
}
