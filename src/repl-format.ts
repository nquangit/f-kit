import { Java } from "./android/java.js";
import { ObjC, baseObjCType, parseObjCTypeEncoding } from "./ios/objc.js";
import type { Logger } from "./core/logger.js";
import { safeHexdump, safeReadUtf8 } from "./native/memory.js";

const defaultMaxPerSecond = 50;
const previewBytes = 64;
const previewItems = 5;

export interface NativeTraceOptions {
  argCount?: number;
  backtrace?: boolean;
  maxPerSecond?: number;
  threadId?: number;
  hex?: {
    arg: number;
    length: number;
  };
}

export interface JavaTraceOptions {
  backtrace?: boolean;
  maxPerSecond?: number;
}

export interface ObjCTraceOptions {
  backtrace?: boolean;
  maxPerSecond?: number;
  /** Call -description on object arguments and return values. Defaults to true; self is never described. */
  describe?: boolean;
}

export interface ResolvedNativeTraceOptions {
  argCount: number;
  backtrace: boolean;
  maxPerSecond: number;
  threadId?: number;
  hex?: {
    arg: number;
    length: number;
  };
}

export function resolveNativeTraceOptions(options: number | NativeTraceOptions = {}): ResolvedNativeTraceOptions {
  const value = typeof options === "number" ? { argCount: options } : options;
  return {
    argCount: nonNegativeInteger(value.argCount ?? 4, "argCount"),
    backtrace: value.backtrace ?? false,
    maxPerSecond: positiveInteger(value.maxPerSecond ?? defaultMaxPerSecond, "maxPerSecond"),
    ...(value.threadId === undefined ? {} : { threadId: nonNegativeInteger(value.threadId, "threadId") }),
    ...(value.hex === undefined
      ? {}
      : {
          hex: {
            arg: nonNegativeInteger(value.hex.arg, "hex.arg"),
            length: positiveInteger(value.hex.length, "hex.length")
          }
        })
  };
}

export function resolveJavaTraceOptions(options: JavaTraceOptions = {}): Required<JavaTraceOptions> {
  return {
    backtrace: options.backtrace ?? false,
    maxPerSecond: positiveInteger(options.maxPerSecond ?? defaultMaxPerSecond, "maxPerSecond")
  };
}

export function resolveObjCTraceOptions(options: ObjCTraceOptions = {}): Required<ObjCTraceOptions> {
  return {
    backtrace: options.backtrace ?? false,
    maxPerSecond: positiveInteger(options.maxPerSecond ?? defaultMaxPerSecond, "maxPerSecond"),
    describe: options.describe ?? true
  };
}

const maxDescriptionLength = 200;

/**
 * Formats Objective-C method arguments from Interceptor args using the method's type encoding.
 * Floating-point arguments travel in vector registers on arm64, so they are skipped when mapping the
 * remaining integer/pointer arguments; anything after a by-value struct is reported as unknown.
 */
export function formatObjCArguments(args: InvocationArguments, types: string, describe: boolean): string[] {
  const encodings = parseObjCTypeEncoding(types).slice(3);
  const values: string[] = [];
  let register = 2;
  let reliable = true;
  for (const encoding of encodings) {
    const kind = baseObjCType(encoding)[0];
    if (!reliable || register > 7) {
      // Apple arm64 packs stack arguments by natural size, so only x0-x7 map 1:1 to args[].
      values.push("<?>");
    } else if (kind === "f" || kind === "d" || kind === "D") {
      values.push(`<${kind === "f" ? "float" : "double"}>`);
    } else if (kind === "{" || kind === "(") {
      values.push("<struct>");
      reliable = false;
    } else {
      values.push(formatObjCValue(args[register], encoding, describe));
      register += 1;
    }
  }
  return values;
}

export function formatObjCReturnValue(retval: NativePointer, types: string, describe: boolean): string {
  const encoding = parseObjCTypeEncoding(types)[0] ?? "^v";
  const kind = baseObjCType(encoding)[0];
  if (kind === "v") {
    return "void";
  }
  if (kind === "f" || kind === "d" || kind === "D" || kind === "{" || kind === "(") {
    return `<${kind === "f" ? "float" : kind === "{" || kind === "(" ? "struct" : "double"}>`;
  }
  return formatObjCValue(retval, encoding, describe);
}

/** Formats one register-sized value according to its Objective-C type encoding. */
export function formatObjCValue(value: NativePointer, encoding: string, describe: boolean): string {
  try {
    const base = baseObjCType(encoding);
    switch (base[0]) {
      case "@": {
        if (value.isNull()) {
          return "nil";
        }
        if (base.startsWith("@?")) {
          return `<block ${value}>`;
        }
        const object = new ObjC.Object(value);
        const className = object.$className;
        // NSProxy subclasses forward -description and can raise; an NSException would abort the target.
        if (!describe || isProxyObject(object)) {
          return `<${className} ${value}>`;
        }
        const description = object.toString();
        const text = description.length > maxDescriptionLength
          ? `${description.slice(0, maxDescriptionLength)}…`
          : description;
        return `(${className}) ${JSON.stringify(text)}`;
      }
      case "#":
        return value.isNull() ? "Nil" : new ObjC.Object(value).toString();
      case ":":
        return value.isNull() ? "NULL" : ObjC.selectorAsString(value);
      case "*":
        return value.isNull() ? "NULL" : JSON.stringify(value.readCString());
      case "B":
        return (value.toInt32() & 0xff) !== 0 ? "YES" : "NO";
      case "c":
        return String((value.toInt32() << 24) >> 24);
      case "C":
        return String(value.toInt32() & 0xff);
      case "s":
        return String((value.toInt32() << 16) >> 16);
      case "S":
        return String(value.toInt32() & 0xffff);
      // ObjC encodes `l`/`L` as 32-bit even on LP64, where `long` itself is encoded as `q`.
      case "i":
      case "l":
        return String(value.toInt32());
      case "I":
      case "L":
        return String(value.toUInt32());
      case "q":
        return formatSigned64(value);
      case "Q":
        return value.toString(10);
      default:
        return safeString(value);
    }
  } catch (error) {
    return `<format failed: ${safeString(error)}>`;
  }
}

/** Two's-complement 64-bit value from a register, using pointer arithmetic only. */
export function formatSigned64(value: NativePointer): string {
  if (Process.pointerSize === 4) {
    return String(value.toInt32());
  }
  return value.compare(ptr("0x8000000000000000")) >= 0
    ? `-${ptr(0).sub(value).toString(10)}`
    : value.toString(10);
}

function isProxyObject(object: ObjC.Object): boolean {
  try {
    let klass: ObjC.Object | null = object.$class;
    while (klass !== null) {
      if (klass.$className === "NSProxy") {
        return true;
      }
      klass = klass.$superClass;
    }
  } catch {
    return true;
  }
  return false;
}

export function createTraceLimiter(maxPerSecond: number, label: string, logger: Logger): () => boolean {
  let windowStarted = Date.now();
  let emitted = 0;
  let dropped = 0;
  let summaryTimer: TimeoutId | null = null;

  const summarize = () => {
    if (dropped > 0) {
      logger.warn(`${label}: trace rate limit dropped ${dropped} call(s)`);
    }
    dropped = 0;
    emitted = 0;
    windowStarted = Date.now();
    summaryTimer = null;
  };

  return () => {
    const now = Date.now();
    if (now - windowStarted >= 1000) {
      if (summaryTimer !== null) {
        clearTimeout(summaryTimer);
      }
      summarize();
      windowStarted = now;
    }
    if (emitted < maxPerSecond) {
      emitted += 1;
      return true;
    }
    dropped += 1;
    if (summaryTimer === null) {
      summaryTimer = setTimeout(summarize, Math.max(1, 1000 - (now - windowStarted)));
    }
    return false;
  };
}

export function formatNativeArguments(
  args: InvocationArguments,
  context: CpuContext,
  options: ResolvedNativeTraceOptions,
  logger: Logger
): Record<string, unknown> {
  const values: string[] = [];
  for (let index = 0; index < options.argCount; index += 1) {
    values.push(safeString(args[index]));
  }

  const metadata: Record<string, unknown> = { args: values };
  if (options.backtrace) {
    try {
      metadata.backtrace = Thread.backtrace(context, Backtracer.ACCURATE)
        .slice(0, 8)
        .map(address => safeString(DebugSymbol.fromAddress(address)));
    } catch (error) {
      metadata.backtrace = [`<backtrace failed: ${safeString(error)}>`];
    }
  }
  if (options.hex !== undefined) {
    const address = args[options.hex.arg];
    metadata.hex = {
      arg: options.hex.arg,
      address: safeString(address),
      dump: safeHexdump(address, options.hex.length, { ansi: false }, logger) ?? "<unreadable>",
      utf8: safeReadUtf8(address, options.hex.length, logger)
    };
  }
  return metadata;
}

export function formatJavaArguments(args: unknown[], types: string[]): string[] {
  return args.map((value, index) => formatJavaValue(value, types[index]));
}

export function formatJavaValue(value: unknown, declaredType?: string): string {
  try {
    if (value === null || value === undefined) {
      return "null";
    }

    const className = javaClassName(value) ?? declaredType;
    if (className === "[B") {
      return formatByteArray(value as ArrayLike<number>);
    }
    if (className === "java.lang.String") {
      return JSON.stringify(String(value));
    }
    if (className?.startsWith("[") === true) {
      return formatJavaArray(value as ArrayLike<unknown>);
    }
    if (isJavaInstance(value, "java.util.Map")) {
      return formatJavaMap(value);
    }
    if (isJavaInstance(value, "java.util.List")) {
      return formatJavaList(value);
    }
    return safeString(value);
  } catch (error) {
    return `<format failed: ${safeString(error)}>`;
  }
}

export function formatJavaBacktrace(): string {
  try {
    const Log = Java.use("android.util.Log") as unknown as {
      getStackTraceString(error: unknown): unknown;
    };
    const Exception = Java.use("java.lang.Exception") as unknown as {
      $new(): unknown;
    };
    return safeString(Log.getStackTraceString(Exception.$new()));
  } catch (error) {
    return `<backtrace failed: ${safeString(error)}>`;
  }
}

function formatByteArray(value: ArrayLike<number>): string {
  const length = Number(value.length);
  const bytes = Array.from({ length: Math.min(length, previewBytes) }, (_, index) => Number(value[index]));
  const hex = bytes.map(byte => (byte & 0xff).toString(16).padStart(2, "0")).join(" ");
  let utf8 = "<unavailable>";
  try {
    const StringClass = Java.use("java.lang.String") as unknown as {
      $new(bytes: unknown, charset: string): unknown;
    };
    utf8 = JSON.stringify(String(StringClass.$new(Java.array("byte", bytes), "UTF-8")));
  } catch {
    // Hex output remains useful if the target cannot construct a UTF-8 string.
  }
  return `byte[${length}] ${hex}${length > bytes.length ? " …" : ""} utf8=${utf8}`;
}

function formatJavaArray(value: ArrayLike<unknown>): string {
  const length = Number(value.length);
  const items = Array.from(
    { length: Math.min(length, previewItems) },
    (_, index) => formatJavaValue(value[index])
  );
  return `[${length} item(s): ${items.join(", ")}${length > items.length ? ", …" : ""}]`;
}

function formatJavaMap(value: unknown): string {
  const map = value as {
    size(): unknown;
    entrySet(): { iterator(): JavaIterator };
  };
  const size = Number(map.size());
  const iterator = map.entrySet().iterator();
  const entries: string[] = [];
  while (entries.length < previewItems && Boolean(iterator.hasNext())) {
    const entry = iterator.next() as { getKey(): unknown; getValue(): unknown };
    entries.push(`${formatJavaValue(entry.getKey())} => ${formatJavaValue(entry.getValue())}`);
  }
  return `Map(${size}) {${entries.join(", ")}${size > entries.length ? ", …" : ""}}`;
}

function formatJavaList(value: unknown): string {
  const list = value as { size(): unknown; get(index: number): unknown };
  const size = Number(list.size());
  const items = Array.from(
    { length: Math.min(size, previewItems) },
    (_, index) => formatJavaValue(list.get(index))
  );
  return `List(${size}) [${items.join(", ")}${size > items.length ? ", …" : ""}]`;
}

interface JavaIterator {
  hasNext(): unknown;
  next(): unknown;
}

function javaClassName(value: unknown): string | undefined {
  try {
    const className = (value as { $className?: unknown }).$className;
    return typeof className === "string" ? className : undefined;
  } catch {
    return undefined;
  }
}

function isJavaInstance(value: unknown, className: string): boolean {
  try {
    const klass = Java.use(className) as unknown as { class: { isInstance(candidate: unknown): unknown } };
    return Boolean(klass.class.isInstance(value));
  } catch {
    return false;
  }
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "<toString failed>";
  }
}
