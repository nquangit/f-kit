import { colorize, colorize256, styleText, type Ansi256Color, type AnsiColor } from "./colors.js";
import { serializeValue, type JsonValue } from "./serialization.js";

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

export interface LoggerOptions {
  level?: LogLevelName;
  mirrorToHost?: boolean;
  includeTimestamp?: boolean;
  includeConsole?: boolean;
  color?: boolean;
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

let currentOptions: Required<LoggerOptions> = {
  level: LogLevel.Info,
  mirrorToHost: false,
  includeTimestamp: true,
  includeConsole: true,
  color: true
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
    : colorize(event.timestamp, "gray", colorEnabled);
  const level = colorize(event.level.toUpperCase().padEnd(5), levelColor[event.level], colorEnabled, ["bold"]);
  const namespace = colorize256(event.namespace, getNamespaceColor(event.namespace), colorEnabled, ["bold"]);

  const prefix = [timestamp, level, namespace].filter(Boolean).join(" ");

  const metadata = event.metadata.length > 0
    ? ` ${styleText(JSON.stringify(event.metadata), ["dim"], colorEnabled)}`
    : "";

  return `[${prefix}] ${colorize(event.message, "white", colorEnabled)}${metadata}`;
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
