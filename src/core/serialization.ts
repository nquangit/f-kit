export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

const maxDepth = 5;

export function serializeValue(value: unknown, depth = 0): JsonValue {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "function") {
    return `[Function ${value.name || "anonymous"}]`;
  }

  if (isNativePointerLike(value)) {
    return {
      type: "NativePointer",
      value: value.toString(),
      isNull: value.isNull()
    };
  }

  if (value instanceof Error) {
    return {
      type: "Error",
      name: value.name,
      message: value.message,
      stack: value.stack ?? null
    };
  }

  if (depth >= maxDepth) {
    return "[MaxDepth]";
  }

  if (Array.isArray(value)) {
    return value.map(item => serializeValue(item, depth + 1));
  }

  if (value instanceof ArrayBuffer) {
    return {
      type: "ArrayBuffer",
      byteLength: value.byteLength
    };
  }

  if (ArrayBuffer.isView(value)) {
    return {
      type: value.constructor.name,
      byteLength: value.byteLength
    };
  }

  if (typeof value === "object") {
    const output: { [key: string]: JsonValue } = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      output[key] = serializeValue(nested, depth + 1);
    }
    return output;
  }

  return String(value);
}

export function serializeError(error: unknown): JsonValue {
  return serializeValue(error);
}

function isNativePointerLike(value: unknown): value is NativePointer {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as { isNull?: unknown; toString?: unknown };
  return typeof candidate.isNull === "function" && typeof candidate.toString === "function";
}
