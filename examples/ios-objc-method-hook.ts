import {
  ObjC,
  createLogger,
  hookObjCMethod,
  readObjCString,
  withObjC
} from "../src/index.js";

export interface IosObjCMethodHookExampleOptions {
  className: string;
  /** `"- selector:"`, `"+ selector"` or a bare selector. */
  method: string;
  /** Interceptor index of an NSString argument to log; 2 is the first method argument. */
  stringArg?: number;
}

/** Logs one Objective-C method call, e.g. `{ className: "NSFileManager", method: "- fileExistsAtPath:" }`. */
export function installIosObjCMethodHookExample(options: IosObjCMethodHookExampleOptions): InvocationListener | null {
  const logger = createLogger("example.ios-objc-method-hook");
  return withObjC(() => hookObjCMethod({
    className: options.className,
    method: options.method,
    logger,
    callbacks: {
      onEnter(args) {
        const self = new ObjC.Object(args[0]);
        logger.info("called", {
          self: self.$className,
          value: options.stringArg === undefined ? null : readObjCString(args[options.stringArg])
        });
      }
    }
  }), { logger }) ?? null;
}
