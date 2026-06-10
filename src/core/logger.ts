import { colorize, colorize256, styleText, type Ansi256Color, type AnsiColor } from "./colors.js";
import { serializeValue, type JsonPrimitive, type JsonValue } from "./serialization.js";

declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

export enum LogLevel {
  Trace = "trace",
  Debug = "debug",
  Info = "info",
  Warn = "warn",
  Error = "error"
}

export type LogLevelName = `${LogLevel}`;
export type LogMetadataFormat = "pretty" | "json";

export interface LoggerOptions {
  level?: LogLevelName;
  mirrorToHost?: boolean;
  includeTimestamp?: boolean;
  includeConsole?: boolean;
  color?: boolean;
  metadataFormat?: LogMetadataFormat;
}

export interface LogEvent {
  type: "log";
  timestamp: string | null;
  namespace: string;
  level: LogLevelName;
  message: string;
  metadata: JsonValue[];
}

export interface Logger {
  namespace: string;
  trace(message: string, ...metadata: unknown[]): void;
  debug(message: string, ...metadata: unknown[]): void;
  info(message: string, ...metadata: unknown[]): void;
  warn(message: string, ...metadata: unknown[]): void;
  error(message: string, ...metadata: unknown[]): void;
}

type JsonRecord = { [key: string]: JsonValue };

const levelWeight: Record<LogLevelName, number> = {
  [LogLevel.Trace]: 0,
  [LogLevel.Debug]: 1,
  [LogLevel.Info]: 2,
  [LogLevel.Warn]: 3,
  [LogLevel.Error]: 4
};

const levelColor: Record<LogLevelName, AnsiColor> = {
  [LogLevel.Trace]: "gray",
  [LogLevel.Debug]: "cyan",
  [LogLevel.Info]: "green",
  [LogLevel.Warn]: "yellow",
  [LogLevel.Error]: "red"
};

const namespacePalette: Ansi256Color[] = [
  { code: 39 },
  { code: 81 },
  { code: 117 },
  { code: 141 },
  { code: 147 },
  { code: 177 },
  { code: 207 },
  { code: 213 },
  { code: 215 },
  { code: 219 },
  { code: 221 },
  { code: 229 },
  { code: 120 },
  { code: 156 },
  { code: 159 },
  { code: 183 },
  { code: 186 },
  { code: 204 },
  { code: 208 },
  { code: 216 }
];

const namespaceColorCache = new Map<string, Ansi256Color>();
const tableRowLimit = 20;
const tableColumnLimit = 8;
const inlineArrayLimit = 8;
const inlineArrayMaxLength = 100;

let currentOptions: Required<LoggerOptions> = {
  level: LogLevel.Info,
  mirrorToHost: false,
  includeTimestamp: true,
  includeConsole: true,
  color: true,
  metadataFormat: "pretty"
};

export function configureLogger(options: LoggerOptions): Required<LoggerOptions> {
  currentOptions = {
    ...currentOptions,
    ...options
  };
  return getLoggerOptions();
}

export function getLoggerOptions(): Required<LoggerOptions> {
  return { ...currentOptions };
}

export function createLogger(namespace: string): Logger {
  return {
    namespace,
    trace: (message, ...metadata) => writeLog(namespace, LogLevel.Trace, message, metadata),
    debug: (message, ...metadata) => writeLog(namespace, LogLevel.Debug, message, metadata),
    info: (message, ...metadata) => writeLog(namespace, LogLevel.Info, message, metadata),
    warn: (message, ...metadata) => writeLog(namespace, LogLevel.Warn, message, metadata),
    error: (message, ...metadata) => writeLog(namespace, LogLevel.Error, message, metadata)
  };
}

function writeLog(namespace: string, level: LogLevelName, message: string, metadata: unknown[]): void {
  if (levelWeight[level] < levelWeight[currentOptions.level]) {
    return;
  }

  const event: LogEvent = {
    type: "log",
    timestamp: currentOptions.includeTimestamp ? new Date().toISOString() : null,
    namespace,
    level,
    message,
    metadata: metadata.map(item => serializeValue(item))
  };

  if (currentOptions.includeConsole) {
    const line = formatLogEvent(event);
    if (level === LogLevel.Error) {
      console.error(line);
    } else if (level === LogLevel.Warn) {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  if (currentOptions.mirrorToHost) {
    try {
      send(event);
    } catch {
      // Logging must never break hooks.
    }
  }
}

function formatLogEvent(event: LogEvent): string {
  const colorEnabled = currentOptions.color;
  const timestamp = event.timestamp === null
    ? null
    : colorize(event.timestamp, "white", colorEnabled, ["dim"]);
  const level = colorize(event.level.toUpperCase().padEnd(5), levelColor[event.level], colorEnabled, ["bold"]);
  const namespace = colorize256(event.namespace, getNamespaceColor(event.namespace), colorEnabled, ["bold"]);

  const prefix = [timestamp, level, namespace].filter(Boolean).join(" ");
  const header = `[${prefix}] ${colorize(event.message, "white", colorEnabled)}`;

  if (event.metadata.length === 0) {
    return header;
  }

  if (currentOptions.metadataFormat === "json") {
    return `${header} ${styleText(JSON.stringify(event.metadata), ["dim"], colorEnabled)}`;
  }

  return `${header}\n${formatPrettyMetadata(event.metadata, colorEnabled)}`;
}

function formatPrettyMetadata(metadata: JsonValue[], colorEnabled: boolean): string {
  const lines = [`${indent(1)}details:`];

  if (metadata.length === 1) {
    lines.push(...formatValueBody(metadata[0], 2, false));
    return styleText(lines.join("\n"), ["dim"], colorEnabled);
  }

  for (let index = 0; index < metadata.length; index += 1) {
    lines.push(...formatNamedValue(`[${index}]`, metadata[index] ?? null, 2, false));
  }

  return styleText(lines.join("\n"), ["dim"], colorEnabled);
}

function formatValueBody(value: JsonValue, depth: number, colorEnabled: boolean): string[] {
  if (isRecord(value)) {
    return formatRecord(value, depth, colorEnabled);
  }

  if (Array.isArray(value)) {
    return formatArrayItems(value, depth, colorEnabled);
  }

  if (typeof value === "string" && isMultilineString(value)) {
    return formatMultilineString(value, depth, colorEnabled);
  }

  return [`${indent(depth)}${formatPrimitive(value, colorEnabled)}`];
}

function formatRecord(record: JsonRecord, depth: number, colorEnabled: boolean): string[] {
  const entries = Object.entries(record);
  if (entries.length === 0) {
    return [`${indent(depth)}${styleText("{}", ["dim"], colorEnabled)}`];
  }

  return entries.flatMap(([key, value]) => formatNamedValue(key, value, depth, colorEnabled));
}

function formatNamedValue(name: string, value: JsonValue, depth: number, colorEnabled: boolean): string[] {
  const currentIndent = indent(depth);
  const key = formatKey(`${name}:`, colorEnabled);

  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return [`${currentIndent}${key} ${styleText("{}", ["dim"], colorEnabled)}`];
    }

    return [
      `${currentIndent}${key}`,
      ...formatRecord(value, depth + 1, colorEnabled)
    ];
  }

  if (Array.isArray(value)) {
    return formatNamedArray(name, value, depth, colorEnabled);
  }

  if (typeof value === "string" && isMultilineString(value)) {
    return [
      `${currentIndent}${key}`,
      ...formatMultilineString(value, depth + 1, colorEnabled)
    ];
  }

  return [`${currentIndent}${key} ${formatPrimitive(value, colorEnabled)}`];
}

function formatNamedArray(name: string, value: JsonValue[], depth: number, colorEnabled: boolean): string[] {
  const currentIndent = indent(depth);
  const key = formatKey(`${name}:`, colorEnabled);

  if (value.length === 0) {
    return [`${currentIndent}${key} ${styleText("[]", ["dim"], colorEnabled)}`];
  }

  if (canFormatInlineArray(value)) {
    return [`${currentIndent}${key} ${formatInlineArray(value as JsonPrimitive[], colorEnabled)}`];
  }

  if (canFormatTable(value)) {
    return [
      `${currentIndent}${key}`,
      ...formatTable(value, depth + 1, colorEnabled)
    ];
  }

  return [
    `${currentIndent}${key}`,
    ...formatArrayItems(value, depth + 1, colorEnabled)
  ];
}

function formatArrayItems(value: JsonValue[], depth: number, colorEnabled: boolean): string[] {
  if (value.length === 0) {
    return [`${indent(depth)}${styleText("[]", ["dim"], colorEnabled)}`];
  }

  if (canFormatInlineArray(value)) {
    return [`${indent(depth)}${formatInlineArray(value as JsonPrimitive[], colorEnabled)}`];
  }

  if (canFormatTable(value)) {
    return formatTable(value, depth, colorEnabled);
  }

  return value.flatMap((item, index) => formatNamedValue(`[${index}]`, item, depth, colorEnabled));
}

function formatTable(rows: JsonRecord[], depth: number, colorEnabled: boolean): string[] {
  const keys = collectTableKeys(rows);
  const headers = ["#", ...keys];
  const rawRows = rows.map((row, index) => [
    String(index),
    ...keys.map(key => primitiveToRaw(getTableCellValue(row, key)))
  ]);
  const widths = headers.map((header, columnIndex) => Math.max(
    header.length,
    ...rawRows.map(row => row[columnIndex]?.length ?? 0)
  ));

  const lines = [
    `${indent(depth)}${headers.map((header, index) => formatTableHeader(padRight(header, widths[index] ?? 0), colorEnabled)).join("  ")}`,
    `${indent(depth)}${headers.map((header, index) => styleText("-".repeat(Math.max(header.length, widths[index] ?? 0)), ["dim"], colorEnabled)).join("  ")}`
  ];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const cells = [
      formatTableCell(rowIndex, padRight(String(rowIndex), widths[0] ?? 0), colorEnabled),
      ...keys.map((key, keyIndex) => {
        const cell = getTableCellValue(row, key);
        return formatTableCell(cell, padRight(primitiveToRaw(cell), widths[keyIndex + 1] ?? 0), colorEnabled);
      })
    ];
    lines.push(`${indent(depth)}${cells.join("  ")}`);
  }

  return lines;
}

function collectTableKeys(rows: JsonRecord[]): string[] {
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) {
        keys.push(key);
      }
    }
  }
  return keys;
}

function getTableCellValue(row: JsonRecord, key: string): JsonPrimitive {
  const value = row[key];
  return isPrimitive(value) ? value : null;
}

function canFormatInlineArray(value: JsonValue[]): boolean {
  if (value.length > inlineArrayLimit || !value.every(isInlinePrimitive)) {
    return false;
  }

  const rawLength = value.map(item => primitiveToRaw(item as JsonPrimitive)).join(", ").length + 2;
  return rawLength <= inlineArrayMaxLength;
}

function canFormatTable(value: JsonValue[]): value is JsonRecord[] {
  if (value.length === 0 || value.length > tableRowLimit || !value.every(isRecord)) {
    return false;
  }

  const keys = collectTableKeys(value);
  if (keys.length === 0 || keys.length > tableColumnLimit) {
    return false;
  }

  return value.every(row => keys.every(key => {
    const cell = row[key];
    return cell === undefined || isInlinePrimitive(cell);
  }));
}

function isRecord(value: JsonValue): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrimitive(value: JsonValue | undefined): value is JsonPrimitive {
  return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isInlinePrimitive(value: JsonValue | undefined): value is JsonPrimitive {
  return isPrimitive(value) && !(typeof value === "string" && isMultilineString(value));
}

function isMultilineString(value: string): boolean {
  return /\r|\n/.test(value);
}

function formatInlineArray(value: JsonPrimitive[], colorEnabled: boolean): string {
  const open = styleText("[", ["dim"], colorEnabled);
  const close = styleText("]", ["dim"], colorEnabled);
  const separator = styleText(", ", ["dim"], colorEnabled);
  return `${open}${value.map(item => formatPrimitive(item, colorEnabled)).join(separator)}${close}`;
}

function formatMultilineString(value: string, depth: number, colorEnabled: boolean): string[] {
  return value.split(/\r?\n/).map(line => `${indent(depth)}${formatString(line, colorEnabled)}`);
}

function formatPrimitive(value: JsonPrimitive, colorEnabled: boolean): string {
  return colorPrimitiveText(value, primitiveToRaw(value), colorEnabled);
}

function formatTableCell(value: JsonPrimitive, paddedText: string, colorEnabled: boolean): string {
  return colorPrimitiveText(value, paddedText, colorEnabled);
}

function colorPrimitiveText(value: JsonPrimitive, text: string, colorEnabled: boolean): string {
  if (value === null) {
    return colorize(text, "gray", colorEnabled);
  }

  if (typeof value === "number") {
    return colorize(text, "yellow", colorEnabled);
  }

  if (typeof value === "boolean") {
    return colorize(text, "magenta", colorEnabled);
  }

  return formatString(text, colorEnabled);
}

function formatString(value: string, colorEnabled: boolean): string {
  return colorize(normalizeString(value), "white", colorEnabled);
}

function formatKey(value: string, colorEnabled: boolean): string {
  return colorize(value, "cyan", colorEnabled, ["bold"]);
}

function formatSectionLabel(value: string, colorEnabled: boolean): string {
  return colorize(value, "gray", colorEnabled, ["bold"]);
}

function formatTableHeader(value: string, colorEnabled: boolean): string {
  return colorize(value, "cyan", colorEnabled, ["bold"]);
}

function primitiveToRaw(value: JsonPrimitive): string {
  if (value === null) {
    return "null";
  }

  if (typeof value === "string") {
    const normalized = normalizeString(value);
    return normalized.length === 0 ? "\"\"" : normalized;
  }

  return String(value);
}

function normalizeString(value: string): string {
  return value.replace(/\t/g, "\\t");
}

function padRight(value: string, width: number): string {
  return value.padEnd(width);
}

function indent(depth: number): string {
  return "  ".repeat(depth);
}

function getNamespaceColor(namespace: string): Ansi256Color {
  const cached = namespaceColorCache.get(namespace);
  if (cached !== undefined) {
    return cached;
  }

  const color = namespacePalette[hashNamespace(namespace) % namespacePalette.length];
  namespaceColorCache.set(namespace, color);
  return color;
}

function hashNamespace(namespace: string): number {
  let hash = 2166136261;
  for (let index = 0; index < namespace.length; index += 1) {
    hash ^= namespace.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}





