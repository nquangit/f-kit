import {
  Java,
  installJavaMethodHook,
  withJava,
  type JavaMethodHookHandle
} from "../android/java.js";
import type { AgentContext, AgentModule } from "../core/agent.js";
import { serializeError } from "../core/serialization.js";
import { attachExport } from "../native/hooks.js";
import { describeNativeAddress } from "../native/inspection.js";

type JavaObject = Record<string, unknown>;

interface JavaMethodOverload {
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaMethodDispatcher {
  overload(...types: string[]): JavaMethodOverload;
}

interface NativeIoContext {
  context: CpuContext;
  ioCapture?: boolean;
  ioPath?: string | null;
  ioBuffer?: NativePointer;
  ioCount?: number;
  ioDescriptor?: number;
  ioDataHex?: string | null;
  ioBacktrace?: string[];
}

interface NativeIoCallbacks {
  onEnter?(this: NativeIoContext, args: InvocationArguments): void;
  onLeave?(this: NativeIoContext, retval: InvocationReturnValue): void;
}

export interface FileIoMonitorConfig {
  enabled?: boolean;
  java?: boolean;
  native?: boolean;
  captureData?: boolean;
  maxCaptureBytes?: number;
  includeBacktrace?: boolean;
  includePaths?: string[];
  excludePaths?: string[];
  includeUnknownPaths?: boolean;
  maxEvents?: number;
  maxStoredEvents?: number;
  logEvents?: boolean;
}

export interface FileIoEvent {
  source: "java" | "native";
  operation: "open" | "read" | "write" | "close";
  path: string | null;
  descriptor: number | null;
  requestedBytes: number | null;
  actualBytes: number | null;
  dataHex: string | null;
  backtrace: string[];
}

const defaults: Required<FileIoMonitorConfig> = {
  enabled: false,
  java: true,
  native: true,
  captureData: false,
  maxCaptureBytes: 64,
  includeBacktrace: false,
  includePaths: [],
  excludePaths: ["/proc/self/fd/"],
  includeUnknownPaths: false,
  maxEvents: 1000,
  maxStoredEvents: 100,
  logEvents: true
};

/**
 * Observe-only file I/O monitor. It never changes arguments or return values and
 * restores Java hooks / detaches native listeners during agent teardown.
 */
export function createFileIoMonitorModule(config: FileIoMonitorConfig = {}): AgentModule {
  const resolved = resolveConfig(config);
  return {
    name: "file-io-monitor",
    enabled: resolved.enabled,
    setup(context) {
      return installFileIoMonitor(context, resolved);
    }
  };
}

function installFileIoMonitor(
  context: AgentContext,
  config: Required<FileIoMonitorConfig>
): () => void {
  const javaHooks: JavaMethodHookHandle[] = [];
  const nativeHooks: InvocationListener[] = [];
  const javaPaths = new Map<string, string>();
  const nativePaths = new Map<number, string>();
  const activeJavaThreads = new Set<number>();
  const storedEvents: FileIoEvent[] = [];
  let eventCount = 0;
  let emitting = false;
  let stopped = false;

  const updateState = (status: "active" | "stopped") => {
    context.setState("fileIoMonitor", {
      status,
      eventCount,
      droppedEvents: Math.max(0, eventCount - storedEvents.length),
      events: [...storedEvents]
    });
  };

  const stop = (limitReached = false): void => {
    if (stopped) {
      javaPaths.clear();
      nativePaths.clear();
      activeJavaThreads.clear();
      return;
    }
    stopped = true;
    if (limitReached) {
      context.logger.warn("file I/O event limit reached", { maxEvents: config.maxEvents });
    }
    if (javaHooks.length > 0) {
      // Restoring .implementation needs an attached JNIEnv, like every other module's teardown.
      withJava(() => {
        for (const hook of javaHooks.splice(0).reverse()) {
          try {
            hook.detach();
          } catch (error) {
            context.logger.warn("failed to detach Java file hook", serializeError(error));
          }
        }
      }, { logger: context.logger, now: true });
    }
    for (const hook of nativeHooks.splice(0).reverse()) {
      try {
        hook.detach();
      } catch (error) {
        context.logger.warn("failed to detach native file hook", serializeError(error));
      }
    }
    javaPaths.clear();
    nativePaths.clear();
    activeJavaThreads.clear();
    updateState("stopped");
  };

  const shouldCapture = (path: string | null): boolean => {
    return !stopped && !emitting && eventCount < config.maxEvents && pathAllowed(path, config);
  };

  const emit = (event: FileIoEvent): void => {
    if (emitting || !shouldCapture(event.path)) {
      return;
    }
    emitting = true;
    let limitReached = false;
    try {
      eventCount += 1;
      storedEvents.push(event);
      while (storedEvents.length > config.maxStoredEvents) {
        storedEvents.shift();
      }
      updateState("active");
      if (config.logEvents) {
        context.logger.info(`${event.source} file ${event.operation}`, event);
      }
      limitReached = eventCount >= config.maxEvents;
    } finally {
      emitting = false;
    }
    if (limitReached) {
      // Detach outside the hook callback that is running right now (Java replacement or Interceptor).
      setTimeout(() => stop(true), 0);
    }
  };

  if (config.maxEvents === 0) {
    stop(true);
    return stop;
  }

  if (config.native) {
    installNativeHooks(context, config, nativePaths, nativeHooks, () => stopped, shouldCapture, emit);
  }

  if (config.java) {
    if (!Java.available) {
      context.logger.warn("Java VM unavailable; Java file I/O hooks skipped");
    } else {
      Java.perform(() => {
        if (!stopped) {
          installJavaHooks(context, config, javaPaths, javaHooks, activeJavaThreads, emit);
        }
      });
    }
  }

  updateState("active");
  return stop;
}

function installNativeHooks(
  context: AgentContext,
  config: Required<FileIoMonitorConfig>,
  paths: Map<number, string>,
  hooks: InvocationListener[],
  isStopped: () => boolean,
  shouldCapture: (path: string | null) => boolean,
  emit: (event: FileIoEvent) => void
): void {
  const attached = new Set<string>();
  const attachOnce = (name: string, callbacks: NativeIoCallbacks): void => {
    const address = findGlobalExport(name);
    if (address === null || attached.has(address.toString())) {
      return;
    }
    attached.add(address.toString());
    const hook = attachExport(
      null,
      name,
      callbacks as unknown as InvocationListenerCallbacks,
      { logger: context.logger }
    );
    if (hook !== null) {
      hooks.push(hook);
    }
  };

  for (const name of ["open", "open64"]) {
    attachOnce(name, {
      onEnter(this: NativeIoContext, args) {
        this.ioPath = readCString(args[0]);
        this.ioCapture = shouldCapture(this.ioPath);
        if (!this.ioCapture) {
          return;
        }
        this.ioBacktrace = nativeBacktrace(this.context, config);
      },
      onLeave(this: NativeIoContext, retval) {
        const descriptor = retval.toInt32();
        if (!isStopped() && descriptor >= 0 && this.ioPath !== null && this.ioPath !== undefined) {
          paths.set(descriptor, this.ioPath);
        }
        if (!this.ioCapture) {
          return;
        }
        emit(makeEvent("native", "open", this.ioPath ?? null, descriptor, null, null, null, this.ioBacktrace));
      }
    });
  }

  for (const name of ["openat", "openat64"]) {
    attachOnce(name, {
      onEnter(this: NativeIoContext, args) {
        this.ioPath = readCString(args[1]);
        this.ioCapture = shouldCapture(this.ioPath);
        if (!this.ioCapture) {
          return;
        }
        this.ioBacktrace = nativeBacktrace(this.context, config);
      },
      onLeave(this: NativeIoContext, retval) {
        const descriptor = retval.toInt32();
        if (!isStopped() && descriptor >= 0 && this.ioPath !== null && this.ioPath !== undefined) {
          paths.set(descriptor, this.ioPath);
        }
        if (!this.ioCapture) {
          return;
        }
        emit(makeEvent("native", "open", this.ioPath ?? null, descriptor, null, null, null, this.ioBacktrace));
      }
    });
  }

  attachOnce("read", {
    onEnter(this: NativeIoContext, args) {
      this.ioDescriptor = args[0].toInt32();
      this.ioPath = paths.get(this.ioDescriptor) ?? null;
      this.ioCapture = shouldCapture(this.ioPath);
      if (!this.ioCapture) {
        return;
      }
      this.ioCount = args[2].toUInt32();
      this.ioBuffer = args[1];
      this.ioBacktrace = nativeBacktrace(this.context, config);
    },
    onLeave(this: NativeIoContext, retval) {
      if (!this.ioCapture || !shouldCapture(this.ioPath ?? null)) {
        return;
      }
      const actual = retval.toInt32();
      const descriptor = this.ioDescriptor ?? null;
      emit(makeEvent(
        "native",
        "read",
        this.ioPath ?? null,
        descriptor,
        this.ioCount ?? null,
        actual,
        actual > 0 ? readHex(this.ioBuffer, actual, config) : null,
        this.ioBacktrace
      ));
    }
  });

  attachOnce("write", {
    onEnter(this: NativeIoContext, args) {
      this.ioDescriptor = args[0].toInt32();
      this.ioPath = paths.get(this.ioDescriptor) ?? null;
      this.ioCapture = shouldCapture(this.ioPath);
      if (!this.ioCapture) {
        return;
      }
      this.ioCount = args[2].toUInt32();
      this.ioDataHex = readHex(args[1], this.ioCount, config);
      this.ioBacktrace = nativeBacktrace(this.context, config);
    },
    onLeave(this: NativeIoContext, retval) {
      if (!this.ioCapture) {
        return;
      }
      emit(makeEvent(
        "native",
        "write",
        this.ioPath ?? null,
        this.ioDescriptor ?? null,
        this.ioCount ?? null,
        retval.toInt32(),
        this.ioDataHex ?? null,
        this.ioBacktrace
      ));
    }
  });

  attachOnce("close", {
    onEnter(this: NativeIoContext, args) {
      const descriptor = args[0].toInt32();
      this.ioPath = paths.get(descriptor) ?? null;
      this.ioDescriptor = descriptor;
      this.ioCapture = shouldCapture(this.ioPath);
      if (!this.ioCapture) {
        return;
      }
      this.ioBacktrace = nativeBacktrace(this.context, config);
    },
    onLeave(this: NativeIoContext) {
      const descriptor = this.ioDescriptor ?? null;
      if (this.ioCapture) {
        emit(makeEvent("native", "close", this.ioPath ?? null, descriptor, null, null, null, this.ioBacktrace));
      }
      if (descriptor !== null) {
        paths.delete(descriptor);
      }
    }
  });
}

function installJavaHooks(
  context: AgentContext,
  config: Required<FileIoMonitorConfig>,
  paths: Map<string, string>,
  hooks: JavaMethodHookHandle[],
  activeThreads: Set<number>,
  emit: (event: FileIoEvent) => void
): void {
  for (const className of ["java.io.FileInputStream", "java.io.FileOutputStream"]) {
    const isInput = className.endsWith("InputStream");
    const constructorOverloads = isInput
      ? [["java.lang.String"], ["java.io.File"]]
      : [["java.lang.String"], ["java.lang.String", "boolean"], ["java.io.File"], ["java.io.File", "boolean"]];

    for (const overload of constructorOverloads) {
      installJavaHook(context, hooks, activeThreads, className, "$init", overload, target => function (...args: unknown[]) {
        const result = target.call(this, ...args);
        const path = javaPath(args[0]);
        paths.set(javaObjectKey(this), path);
        emit(makeEvent("java", "open", path, null, null, null, null, javaBacktrace(config)));
        return result;
      });
    }

    installJavaHook(context, hooks, activeThreads, className, "close", [], target => function (...args: unknown[]) {
      const key = javaObjectKey(this);
      const path = paths.get(key) ?? null;
      const result = target.call(this, ...args);
      emit(makeEvent("java", "close", path, null, null, null, null, javaBacktrace(config)));
      paths.delete(key);
      return result;
    });

    if (isInput) {
      installJavaHook(context, hooks, activeThreads, className, "read", [], target => function (...args: unknown[]) {
        const result = Number(target.call(this, ...args));
        emit(makeEvent(
          "java",
          "read",
          paths.get(javaObjectKey(this)) ?? null,
          null,
          1,
          result < 0 ? result : 1,
          config.captureData && result >= 0 ? bytesToHex([result & 0xff]) : null,
          javaBacktrace(config)
        ));
        return result;
      });

      for (const overload of [["[B"], ["[B", "int", "int"]]) {
        installJavaHook(context, hooks, activeThreads, className, "read", overload, target => function (...args: unknown[]) {
          const result = Number(target.call(this, ...args));
          const offset = overload.length === 3 ? Number(args[1]) : 0;
          const requested = overload.length === 3 ? Number(args[2]) : javaArrayLength(args[0]);
          emit(makeEvent(
            "java",
            "read",
            paths.get(javaObjectKey(this)) ?? null,
            null,
            requested,
            result,
            result > 0 ? javaBytesToHex(args[0], offset, result, config) : null,
            javaBacktrace(config)
          ));
          return result;
        });
      }
    } else {
      installJavaHook(context, hooks, activeThreads, className, "write", ["int"], target => function (...args: unknown[]) {
        const value = Number(args[0]) & 0xff;
        emit(makeEvent(
          "java",
          "write",
          paths.get(javaObjectKey(this)) ?? null,
          null,
          1,
          1,
          config.captureData ? bytesToHex([value]) : null,
          javaBacktrace(config)
        ));
        return target.call(this, ...args);
      });

      for (const overload of [["[B"], ["[B", "int", "int"]]) {
        installJavaHook(context, hooks, activeThreads, className, "write", overload, target => function (...args: unknown[]) {
          const offset = overload.length === 3 ? Number(args[1]) : 0;
          const requested = overload.length === 3 ? Number(args[2]) : javaArrayLength(args[0]);
          emit(makeEvent(
            "java",
            "write",
            paths.get(javaObjectKey(this)) ?? null,
            null,
            requested,
            requested,
            javaBytesToHex(args[0], offset, requested, config),
            javaBacktrace(config)
          ));
          return target.call(this, ...args);
        });
      }
    }
  }
}

function installJavaHook(
  context: AgentContext,
  hooks: JavaMethodHookHandle[],
  activeThreads: Set<number>,
  className: string,
  methodName: string,
  overload: string[],
  implementation: (target: JavaMethodOverload) => (this: unknown, ...args: unknown[]) => unknown
): void {
  try {
    const klass = Java.use(className) as unknown as JavaObject;
    const dispatcher = klass[methodName] as JavaMethodDispatcher;
    const target = dispatcher.overload(...overload);
    const hookedImplementation = implementation(target);
    const hook = installJavaMethodHook({
      className,
      methodName,
      overload,
      implementation(this: unknown, ...args: unknown[]) {
        const threadId = Process.getCurrentThreadId();
        if (activeThreads.has(threadId)) {
          return target.call(this, ...args);
        }
        activeThreads.add(threadId);
        try {
          return hookedImplementation.apply(this, args);
        } finally {
          activeThreads.delete(threadId);
        }
      },
      logger: context.logger
    });
    if (hook !== null) {
      hooks.push(hook);
    }
  } catch (error) {
    context.logger.debug("Java file I/O overload unavailable", {
      className,
      methodName,
      overload,
      error: serializeError(error)
    });
  }
}

function makeEvent(
  source: FileIoEvent["source"],
  operation: FileIoEvent["operation"],
  path: string | null,
  descriptor: number | null,
  requestedBytes: number | null,
  actualBytes: number | null,
  dataHex: string | null,
  backtrace: string[] | undefined
): FileIoEvent {
  return {
    source,
    operation,
    path,
    descriptor,
    requestedBytes,
    actualBytes,
    dataHex,
    backtrace: backtrace ?? []
  };
}

function pathAllowed(path: string | null, config: Required<FileIoMonitorConfig>): boolean {
  if (path === null) {
    return config.includeUnknownPaths;
  }
  const normalized = (path ?? "").toLowerCase();
  if (config.excludePaths.some(item => normalized.includes(item.toLowerCase()))) {
    return false;
  }
  return config.includePaths.length === 0
    || config.includePaths.some(item => normalized.includes(item.toLowerCase()));
}

function findGlobalExport(name: string): NativePointer | null {
  try {
    return Module.getGlobalExportByName(name);
  } catch {
    return null;
  }
}

function readCString(address: NativePointer): string | null {
  try {
    return address.isNull() ? null : address.readUtf8String();
  } catch {
    return null;
  }
}

function readHex(
  address: NativePointer | undefined,
  byteLength: number,
  config: Required<FileIoMonitorConfig>
): string | null {
  if (!config.captureData || address === undefined || address.isNull()) {
    return null;
  }
  try {
    const length = Math.min(Math.max(0, byteLength), config.maxCaptureBytes);
    const data = address.readByteArray(length);
    return data === null ? null : bytesToHex(new Uint8Array(data));
  } catch {
    return null;
  }
}

function javaBytesToHex(
  value: unknown,
  offset: number,
  byteLength: number,
  config: Required<FileIoMonitorConfig>
): string | null {
  if (!config.captureData) {
    return null;
  }
  try {
    const bytes = value as { [index: number]: number; length?: number };
    const limit = Math.min(Math.max(0, byteLength), config.maxCaptureBytes);
    const output: number[] = [];
    for (let index = 0; index < limit; index += 1) {
      output.push(Number(bytes[offset + index]) & 0xff);
    }
    return bytesToHex(output);
  } catch {
    return null;
  }
}

function bytesToHex(bytes: ArrayLike<number>): string {
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join(" ");
}

function javaArrayLength(value: unknown): number {
  const length = (value as { length?: number } | null)?.length;
  return typeof length === "number" ? length : 0;
}

function javaPath(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    const target = value as JavaObject;
    const method = target.getAbsolutePath;
    return typeof method === "function" ? String(method.call(target)) : String(value);
  } catch {
    return String(value);
  }
}

function javaObjectKey(value: unknown): string {
  try {
    const target = value as JavaObject;
    const method = target.hashCode;
    return typeof method === "function" ? String(method.call(target)) : String(value);
  } catch {
    return String(value);
  }
}

function javaBacktrace(config: Required<FileIoMonitorConfig>): string[] {
  if (!config.includeBacktrace) {
    return [];
  }
  try {
    const ThreadClass = Java.use("java.lang.Thread") as unknown as JavaObject;
    const currentThread = (ThreadClass.currentThread as () => JavaObject)();
    const stack = (currentThread.getStackTrace as () => ArrayLike<unknown>)();
    return Array.from(stack, item => String(item)).slice(2, 18);
  } catch {
    return [];
  }
}

function nativeBacktrace(
  context: CpuContext,
  config: Required<FileIoMonitorConfig>
): string[] {
  if (!config.includeBacktrace) {
    return [];
  }
  try {
    return Thread.backtrace(context, Backtracer.ACCURATE)
      .slice(0, 16)
      .map(address => {
        const details = describeNativeAddress(address);
        return details.symbol === null
          ? `${details.moduleName ?? "?"}+${details.offset ?? details.address}`
          : `${details.moduleName ?? "?"}!${details.symbol}+${details.offset ?? "0"}`;
      });
  } catch {
    return [];
  }
}

function resolveConfig(config: FileIoMonitorConfig): Required<FileIoMonitorConfig> {
  const resolved = { ...defaults, ...config };
  return {
    ...resolved,
    maxCaptureBytes: normalizePositiveInteger(resolved.maxCaptureBytes, defaults.maxCaptureBytes),
    maxEvents: normalizePositiveInteger(resolved.maxEvents, defaults.maxEvents),
    maxStoredEvents: normalizePositiveInteger(resolved.maxStoredEvents, defaults.maxStoredEvents)
  };
}

function normalizePositiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}
