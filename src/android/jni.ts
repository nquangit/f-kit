import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { describeNativeAddress } from "../native/inspection.js";
import { Java } from "./java.js";

interface JniInvocationContext {
  context: CpuContext;
}

export interface JniRegistrationMonitorOptions {
  moduleName?: string;
  maxRegistrations?: number;
  includeBacktrace?: boolean;
  logger?: Logger;
  onRegistration?: (registration: JniRegistration) => void;
}

export interface JniRegistration {
  className: string | null;
  methodName: string;
  signature: string;
  address: string;
  moduleName: string | null;
  modulePath: string | null;
  offset: string | null;
  symbol: string | null;
  backtrace: string[];
}

export interface JniRegistrationMonitor {
  symbolNames: string[];
  getRegistrations(): JniRegistration[];
  detach(): void;
}

/**
 * Watches Android Runtime RegisterNatives calls. This helper is intentionally
 * on-demand because enumerating libart symbols and logging every registration
 * may be noisy during startup.
 */
export function monitorJniRegistrations(
  options: JniRegistrationMonitorOptions = {}
): JniRegistrationMonitor {
  const moduleName = options.moduleName ?? "libart.so";
  const logger = options.logger ?? createLogger("android.jni");
  const maxRegistrations = normalizeLimit(options.maxRegistrations, 2000);
  const module = Process.getModuleByName(moduleName);
  const symbols = module.enumerateSymbols().filter(symbol =>
    symbol.type === "function"
      && symbol.name.includes("RegisterNatives")
      && !symbol.name.includes("UnregisterNatives")
      && !symbol.name.includes("CheckJNI")
  );
  const uniqueSymbols = symbols.filter((symbol, index, items) =>
    items.findIndex(item => item.address.equals(symbol.address)) === index
  );

  if (uniqueSymbols.length === 0) {
    throw new Error(`RegisterNatives implementation not found in ${moduleName}`);
  }

  const listeners: InvocationListener[] = [];
  const registrations: JniRegistration[] = [];
  let detached = false;

  for (const symbol of uniqueSymbols) {
    try {
      const listener = Interceptor.attach(symbol.address, {
        onEnter(this: InvocationContext, args) {
          if (detached || registrations.length >= maxRegistrations) {
            return;
          }

          const state = this as unknown as JniInvocationContext;
          const methods = args[2];
          const count = args[3].toInt32();
          if (methods.isNull() || count <= 0 || count > 16384) {
            return;
          }

          const className = getJniClassName(args[1]);
          const backtrace = options.includeBacktrace === true
            ? Thread.backtrace(state.context, Backtracer.ACCURATE)
              .slice(0, 16)
              .map(address => DebugSymbol.fromAddress(address).toString())
            : [];

          for (let index = 0; index < count && registrations.length < maxRegistrations; index += 1) {
            try {
              const entry = methods.add(index * Process.pointerSize * 3);
              const namePointer = entry.readPointer();
              const signaturePointer = entry.add(Process.pointerSize).readPointer();
              const functionPointer = entry.add(Process.pointerSize * 2).readPointer();
              if (namePointer.isNull() || signaturePointer.isNull() || functionPointer.isNull()) {
                continue;
              }

              const details = describeNativeAddress(functionPointer);
              const methodName = namePointer.readCString();
              const signature = signaturePointer.readCString();
              if (methodName === null || signature === null) {
                continue;
              }
              const registration: JniRegistration = {
                className,
                methodName,
                signature,
                address: details.address,
                moduleName: details.moduleName,
                modulePath: details.modulePath,
                offset: details.offset,
                symbol: details.symbol,
                backtrace
              };
              registrations.push(registration);
              logger.info("JNI native method registered", registration);
              options.onRegistration?.(registration);
            } catch (error) {
              logger.debug("failed to decode JNINativeMethod entry", {
                index,
                error: serializeError(error)
              });
            }
          }
        }
      });
      listeners.push(listener);
    } catch (error) {
      logger.debug("failed to attach RegisterNatives candidate", {
        symbol: symbol.name,
        address: symbol.address,
        error: serializeError(error)
      });
    }
  }

  if (listeners.length === 0) {
    throw new Error(`Unable to attach RegisterNatives in ${moduleName}`);
  }

  logger.info("JNI registration monitor ready", {
    moduleName,
    hooks: listeners.length,
    symbols: uniqueSymbols.map(symbol => symbol.name)
  });

  return {
    symbolNames: uniqueSymbols.map(symbol => symbol.name),
    getRegistrations() {
      return [...registrations];
    },
    detach() {
      if (detached) {
        return;
      }
      detached = true;
      for (const listener of listeners.reverse()) {
        listener.detach();
      }
      logger.info("JNI registration monitor stopped", { registrations: registrations.length });
    }
  };
}

function getJniClassName(classHandle: NativePointer): string | null {
  if (!Java.available) {
    return null;
  }
  try {
    const env = Java.vm.tryGetEnv();
    return env === null ? null : String(env.getClassName(classHandle));
  } catch {
    return null;
  }
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(0, Math.floor(value));
}
