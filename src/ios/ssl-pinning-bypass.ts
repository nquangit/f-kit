import type { AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { attachExport, attachNativeAddress } from "../native/hooks.js";
import { findExport } from "../native/modules.js";
import { listObjCClasses } from "./inspection.js";
import { ObjC, hookObjCMethod, objcMethodLabel, readObjCString } from "./objc.js";

// Techniques follow SSL Kill Switch 2/3 (BoringSSL custom verify + PSK identity) and objection's
// iOS pinning hooks (SecTrust, NSURLSession delegate, AFNetworking, TrustKit).

export interface IosSslPinningBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  /** SecTrustEvaluate, SecTrustEvaluateWithError and SecTrustGetTrustResult report success. */
  secTrustHooks?: boolean;
  /** libboringssl.dylib: force SSL_VERIFY_NONE and a PSK identity, the system TLS stack's own check. */
  boringSslHooks?: boolean;
  /** Answer server-trust challenges in NSURLSession/WKWebView delegates of app classes with the server's trust. */
  delegateHooks?: boolean;
  /** AFNetworking AFSecurityPolicy and TrustKit TSKPinningValidator. */
  libraryHooks?: boolean;
  /** Extra module path prefixes searched for delegate classes (defaults to the app bundle). */
  appPaths?: string[];
}

interface DelegateSelector {
  method: string;
  challengeArg: number;
  handlerArg: number;
}

// Interceptor argument indexes include self (0) and _cmd (1).
const delegateSelectors: DelegateSelector[] = [
  { method: "- URLSession:didReceiveChallenge:completionHandler:", challengeArg: 3, handlerArg: 4 },
  { method: "- URLSession:task:didReceiveChallenge:completionHandler:", challengeArg: 4, handlerArg: 5 },
  { method: "- webView:didReceiveAuthenticationChallenge:completionHandler:", challengeArg: 3, handlerArg: 4 }
];

const kSecTrustResultProceed = 1;
const sslVerifyNone = 0;
const urlSessionAuthChallengeUseCredential = 0;
const serverTrustMethod = "NSURLAuthenticationMethodServerTrust";
// struct Block_layout: isa, int flags, int reserved, then the invoke function pointer.
const blockInvokeOffset = Process.pointerSize + 8;

export function createIosSslPinningBypassModule(config: IosSslPinningBypassConfig = {}): AgentModule {
  return {
    name: "ios-ssl-pinning-bypass",
    enabled: config.enabled ?? true,
    setup(context) {
      const listeners: InvocationListener[] = [];
      const cleanups: Array<() => void> = [];
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }
        if (!ObjC.available) {
          context.setState("iosSslPinningBypass", { enabled: true, status: "idle", installedHooks: 0 });
          context.logger.info("Objective-C runtime not available; iOS SSL pinning bypass idle");
          return;
        }
        const logger = context.logger;
        const once = createOnceLogger(logger);
        try {
          if (config.secTrustHooks ?? true) {
            installSecTrustHooks(listeners, logger, once);
          }
          if (config.boringSslHooks ?? true) {
            installBoringSslHooks(listeners, logger, once);
          }
          if (config.delegateHooks ?? true) {
            installDelegateHooks(listeners, cleanups, config.appPaths, logger, once);
          }
          if (config.libraryHooks ?? true) {
            installLibraryHooks(listeners, logger, once);
          }
        } catch (error) {
          logger.error("iOS SSL pinning bypass setup failed", serializeError(error));
        }
        context.setState("iosSslPinningBypass", { enabled: true, installedHooks: listeners.length });
        logger.info("iOS SSL pinning bypass ready", { installedHooks: listeners.length });
      }, Math.max(0, config.delayMs ?? 0));

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        for (const listener of listeners.splice(0).reverse()) {
          try {
            listener.detach();
          } catch (error) {
            context.logger.error("failed to detach iOS SSL pinning hook", serializeError(error));
          }
        }
        for (const cleanup of cleanups.splice(0).reverse()) {
          try {
            cleanup();
          } catch (error) {
            context.logger.error("failed to restore iOS SSL pinning state", serializeError(error));
          }
        }
        context.setState("iosSslPinningBypass", { enabled: true, installedHooks: 0 });
      };
    }
  };
}

type OnceLogger = (target: string, message: string, metadata?: Record<string, unknown>) => void;

/** Logs each bypass target at info the first time, then at debug, so per-connection hooks stay quiet. */
function createOnceLogger(logger: Logger): OnceLogger {
  const seen = new Set<string>();
  return (target, message, metadata = {}) => {
    if (seen.has(target)) {
      logger.debug(message, { target, ...metadata });
      return;
    }
    seen.add(target);
    logger.info(message, { target, ...metadata });
  };
}

interface OutParamState {
  out?: NativePointer;
}

function installSecTrustHooks(listeners: InvocationListener[], logger: Logger, once: OnceLogger): void {
  const cfReleaseAddress = findExport(null, "CFRelease", logger);
  const cfRelease = cfReleaseAddress === null ? null : new NativeFunction(cfReleaseAddress, "void", ["pointer"]);

  push(listeners, attachExport(null, "SecTrustEvaluateWithError", {
    onEnter(args) {
      (this as InvocationContext & OutParamState).out = args[1];
    },
    onLeave(retval) {
      const errorOut = (this as InvocationContext & OutParamState).out;
      if (errorOut !== undefined && !errorOut.isNull()) {
        const error = errorOut.readPointer();
        if (!error.isNull()) {
          cfRelease?.(error);
          errorOut.writePointer(NULL);
        }
      }
      retval.replace(ptr(1));
      once("SecTrustEvaluateWithError", "bypassing SecTrustEvaluateWithError");
    }
  }, { logger }));

  for (const name of ["SecTrustEvaluate", "SecTrustGetTrustResult"]) {
    push(listeners, attachExport(null, name, {
      onEnter(args) {
        (this as InvocationContext & OutParamState).out = args[1];
      },
      onLeave(retval) {
        const resultOut = (this as InvocationContext & OutParamState).out;
        if (resultOut !== undefined && !resultOut.isNull()) {
          resultOut.writeU32(kSecTrustResultProceed);
        }
        retval.replace(ptr(0));
        once(name, `bypassing ${name}`);
      }
    }, { logger }));
  }
}

function installBoringSslHooks(listeners: InvocationListener[], logger: Logger, once: OnceLogger): void {
  const moduleName = "libboringssl.dylib";
  if (Process.findModuleByName(moduleName) === null) {
    logger.info("libboringssl.dylib not loaded yet; BoringSSL hooks skipped (spawn the app to cover it)");
    return;
  }
  // Mode only: with SSL_VERIFY_NONE BoringSSL turns ssl_verify_invalid from the system callback into
  // ssl_verify_ok, and no pointer into this script outlives unload.
  for (const name of ["SSL_CTX_set_custom_verify", "SSL_set_custom_verify"]) {
    push(listeners, attachExport(moduleName, name, {
      onEnter(args) {
        args[1] = ptr(sslVerifyNone);
        once(name, `forcing SSL_VERIFY_NONE in ${name}`);
      }
    }, { logger }));
  }
  // The system verify callback trusts PSK sessions; a non-NULL identity makes it return ssl_verify_ok.
  // The string is only checked for NULL during the call, so nothing keeps it after detach.
  const pskIdentity = Memory.allocUtf8String("notarealPSKidentity");
  push(listeners, attachExport(moduleName, "SSL_get_psk_identity", {
    onLeave(retval) {
      if (retval.isNull()) {
        retval.replace(pskIdentity);
        once("SSL_get_psk_identity", "returning PSK identity from SSL_get_psk_identity");
      }
    }
  }, { logger }));
}

function installDelegateHooks(
  listeners: InvocationListener[],
  cleanups: Array<() => void>,
  appPaths: string[] | undefined,
  logger: Logger,
  once: OnceLogger
): void {
  const NSURLCredential = ObjC.classes.NSURLCredential;
  if (NSURLCredential === undefined) {
    logger.warn("delegate challenge hooks unavailable: NSURLCredential missing");
    return;
  }
  // The app's own completion handler is never replaced. Instead its invoke function is hooked and the
  // disposition/credential arguments are rewritten for handlers recorded here. Interceptor hooks vanish on
  // unload, so a handler called later simply runs with the app's own disposition instead of crashing.
  const pending = new Map<string, ObjC.Object>();
  const hookedInvokes = new Set<string>();
  cleanups.push(() => {
    for (const credential of pending.values()) {
      credential.release();
    }
    pending.clear();
  });

  const hookHandlerInvoke = (handler: NativePointer): void => {
    const invoke = handler.add(blockInvokeOffset).readPointer().strip();
    const key = invoke.toString();
    if (hookedInvokes.has(key)) {
      return;
    }
    hookedInvokes.add(key);
    push(listeners, attachNativeAddress(invoke, {
      // Block invoke ABI: args[0] = block, args[1] = disposition (NSInteger), args[2] = NSURLCredential *.
      onEnter(args) {
        const handlerKey = args[0].toString();
        const credential = pending.get(handlerKey);
        if (credential === undefined) {
          return;
        }
        pending.delete(handlerKey);
        args[1] = ptr(urlSessionAuthChallengeUseCredential);
        args[2] = credential.handle;
        (this as InvocationContext & { credential?: ObjC.Object }).credential = credential;
      },
      onLeave() {
        (this as InvocationContext & { credential?: ObjC.Object }).credential?.release();
      }
    }, { logger, label: "challenge completion handler" }));
    // Commit now: the delegate may call the handler synchronously, right after this onEnter returns.
    Interceptor.flush();
  };

  let classNames: string[] = [];
  try {
    classNames = listObjCClasses({ scope: "app", appPaths });
  } catch (error) {
    logger.warn("could not enumerate app Objective-C classes", serializeError(error));
  }

  for (const className of classNames) {
    let ownMethods: string[];
    try {
      ownMethods = ObjC.classes[className]?.$ownMethods ?? [];
    } catch {
      continue;
    }
    for (const selector of delegateSelectors) {
      if (!ownMethods.includes(selector.method)) {
        continue;
      }
      const label = objcMethodLabel(className, selector.method);
      push(listeners, hookObjCMethod({
        className,
        method: selector.method,
        logger,
        callbacks: {
          onEnter(args) {
            try {
              const handler = args[selector.handlerArg];
              if (handler.isNull()) {
                return;
              }
              const challenge = new ObjC.Object(args[selector.challengeArg]);
              const space = challenge.protectionSpace();
              if (readObjCString(space.authenticationMethod().handle) !== serverTrustMethod) {
                return;
              }
              const trust = space.serverTrust() as NativePointer | null;
              if (trust === null || trust.isNull()) {
                return;
              }
              hookHandlerInvoke(handler);
              // Retain last, so a failure above leaks nothing. A handler the app copies to a new address
              // (stack block) is not matched and keeps the app's own disposition.
              const credential = NSURLCredential.credentialForTrust_(trust).retain();
              pending.get(handler.toString())?.release();
              pending.set(handler.toString(), credential);
              once(label, "answering server-trust challenge with the server's own trust", { delegate: label });
            } catch (error) {
              logger.debug("delegate challenge hook skipped", { delegate: label, error: serializeError(error) });
            }
          }
        }
      }));
    }
  }
}

function installLibraryHooks(listeners: InvocationListener[], logger: Logger, once: OnceLogger): void {
  if (ObjC.classes.AFSecurityPolicy !== undefined) {
    const className = "AFSecurityPolicy";
    push(listeners, hookObjCMethod({
      className,
      method: "- evaluateServerTrust:forDomain:",
      logger,
      callbacks: {
        onLeave(retval) {
          retval.replace(ptr(1));
          once("AFSecurityPolicy.evaluate", "bypassing -[AFSecurityPolicy evaluateServerTrust:forDomain:]");
        }
      }
    }));
    // AFSSLPinningModeNone = 0.
    for (const method of ["- setSSLPinningMode:", "+ policyWithPinningMode:", "+ policyWithPinningMode:withPinnedCertificates:"]) {
      push(listeners, hookObjCMethod({
        className,
        method,
        logger,
        callbacks: {
          onEnter(args) {
            args[2] = ptr(0);
            once(`AFSecurityPolicy${method}`, "forcing AFSSLPinningModeNone", { method });
          }
        }
      }));
    }
    push(listeners, hookObjCMethod({
      className,
      method: "- setAllowInvalidCertificates:",
      logger,
      callbacks: {
        onEnter(args) {
          args[2] = ptr(1);
        }
      }
    }));
  }

  if (ObjC.classes.TSKPinningValidator !== undefined) {
    // TSKTrustDecisionShouldAllowConnection = 0.
    push(listeners, hookObjCMethod({
      className: "TSKPinningValidator",
      method: "- evaluateTrust:forHostname:",
      logger,
      callbacks: {
        onLeave(retval) {
          retval.replace(ptr(0));
          once("TSKPinningValidator", "bypassing -[TSKPinningValidator evaluateTrust:forHostname:]");
        }
      }
    }));
  }
}

function push(listeners: InvocationListener[], listener: InvocationListener | null): void {
  if (listener !== null) {
    listeners.push(listener);
  }
}
