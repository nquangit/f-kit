import ObjC from "frida-objc-bridge";
import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import { attachNativeAddress } from "../native/hooks.js";

export { ObjC };

export type ObjCMethodKind = "-" | "+";

export interface WithObjCOptions {
  logger?: Logger;
}

export interface ResolvedObjCMethod {
  className: string;
  /** Frida-style method name: `"- fileExistsAtPath:"` or `"+ defaultManager"`. */
  method: string;
  selector: string;
  kind: ObjCMethodKind;
  implementation: NativePointer;
  /** Objective-C type encoding, e.g. `B24@0:8@16`. */
  types: string;
}

export interface HookObjCMethodOptions {
  className: string;
  /** `"- selector:"`, `"+ selector"` or a bare selector (instance method first, then class method). */
  method: string;
  callbacks: InvocationListenerCallbacks;
  logger?: Logger;
}

/**
 * Runs `fn` when the process has an Objective-C runtime. Unlike Java there is no VM thread to attach,
 * so the callback runs synchronously; errors are logged and turned into `undefined`.
 */
export function withObjC<T>(fn: () => T, options: WithObjCOptions = {}): T | undefined {
  const logger = options.logger ?? createLogger("ios.objc");
  if (!ObjC.available) {
    logger.warn("Objective-C runtime is not available in this process");
    return undefined;
  }
  try {
    return fn();
  } catch (error) {
    logger.error("Objective-C callback failed", serializeError(error));
    return undefined;
  }
}

export function useObjCClass(className: string, logger: Logger = createLogger("ios.objc")): ObjC.Object | null {
  if (!ObjC.available) {
    logger.debug("Objective-C runtime is not available in this process");
    return null;
  }
  const klass = ObjC.classes[className];
  if (klass === undefined) {
    logger.debug("Objective-C class not loaded", { className });
    return null;
  }
  return klass;
}

/** Resolves a method without hooking it. Returns null when the class or method is missing. */
export function resolveObjCMethod(className: string, method: string): ResolvedObjCMethod | null {
  if (!ObjC.available) {
    return null;
  }
  const klass = ObjC.classes[className];
  if (klass === undefined) {
    return null;
  }
  for (const candidate of methodCandidates(method)) {
    let found: ObjC.ObjectMethod | undefined;
    try {
      found = klass[candidate] as ObjC.ObjectMethod | undefined;
    } catch {
      found = undefined;
    }
    if (found === undefined || found === null || !(found.implementation instanceof NativePointer)) {
      continue;
    }
    return {
      className,
      method: candidate,
      selector: candidate.slice(2),
      kind: candidate[0] as ObjCMethodKind,
      implementation: found.implementation,
      types: found.types
    };
  }
  return null;
}

/**
 * Attaches Interceptor callbacks to a method's current implementation (IMP). `args[0]` is `self`,
 * `args[1]` the selector, `args[2...]` the method arguments. Interceptor hooks keep working when other
 * tools swizzle the same method, and detach cleanly on unload.
 */
export function hookObjCMethod(options: HookObjCMethodOptions): InvocationListener | null {
  const logger = options.logger ?? createLogger("ios.hook");
  const resolved = resolveObjCMethod(options.className, options.method);
  if (resolved === null) {
    logger.debug("optional Objective-C method unavailable", {
      target: objcMethodLabel(options.className, options.method)
    });
    return null;
  }
  return attachNativeAddress(resolved.implementation, options.callbacks, {
    logger,
    label: objcMethodLabel(resolved.className, resolved.method)
  });
}

/** `"- foo:bar:"` on `Cls` -> `-[Cls foo:bar:]`. */
export function objcMethodLabel(className: string, method: string): string {
  const match = /^([+-])\s*(.+)$/.exec(method.trim());
  const kind = match?.[1] ?? "-";
  const selector = match?.[2] ?? method.trim();
  return `${kind}[${className} ${selector}]`;
}

/** Reads an `NSString *` (or any object's description). Returns null for nil or unreadable pointers. */
export function readObjCString(pointer: NativePointer): string | null {
  if (!ObjC.available || pointer.isNull()) {
    return null;
  }
  try {
    return new ObjC.Object(pointer).toString();
  } catch {
    return null;
  }
}

/**
 * Splits an Objective-C type encoding into one entry per value: return type, `self`, `_cmd`, then the
 * arguments. Stack offsets are dropped: `B24@0:8@16` -> `["B", "@", ":", "@"]`.
 */
export function parseObjCTypeEncoding(types: string): string[] {
  const parts: string[] = [];
  let index = 0;
  while (index < types.length) {
    const start = index;
    index = skipObjCType(types, index);
    if (index <= start) {
      break;
    }
    parts.push(types.slice(start, index));
    while (index < types.length && isDigit(types[index])) {
      index += 1;
    }
  }
  return parts;
}

/** Strips type qualifiers (`r`, `n`, `o`, ...) so callers can switch on the first character. */
export function baseObjCType(encoding: string): string {
  return encoding.replace(/^[rnNoORV]+/, "");
}

function skipObjCType(types: string, start: number): number {
  let index = start;
  while (index < types.length && "rnNoORV".includes(types[index])) {
    index += 1;
  }
  const kind = types[index];
  if (kind === undefined) {
    return index;
  }
  if (kind === "@") {
    index += 1;
    if (types[index] === "?") {
      index += 1;
      return types[index] === "<" ? closingIndex(types, index, "<", ">") : index;
    }
    if (types[index] === "\"") {
      const end = types.indexOf("\"", index + 1);
      return end === -1 ? types.length : end + 1;
    }
    return index;
  }
  if (kind === "^") {
    return skipObjCType(types, index + 1);
  }
  if (kind === "{") {
    return closingIndex(types, index, "{", "}");
  }
  if (kind === "(") {
    return closingIndex(types, index, "(", ")");
  }
  if (kind === "[") {
    return closingIndex(types, index, "[", "]");
  }
  if (kind === "b") {
    index += 1;
    while (index < types.length && isDigit(types[index])) {
      index += 1;
    }
    return index;
  }
  return index + 1;
}

function closingIndex(types: string, start: number, open: string, close: string): number {
  let depth = 0;
  let quoted = false;
  for (let index = start; index < types.length; index += 1) {
    const char = types[index];
    if (char === "\"") {
      quoted = !quoted;
    } else if (!quoted && char === open) {
      depth += 1;
    } else if (!quoted && char === close) {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return types.length;
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function methodCandidates(method: string): string[] {
  const trimmed = method.trim();
  const match = /^([+-])\s*(.+)$/.exec(trimmed);
  if (match !== null) {
    return [`${match[1]} ${match[2]}`];
  }
  return [`- ${trimmed}`, `+ ${trimmed}`];
}
