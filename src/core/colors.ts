export type AnsiColor =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white"
  | "gray";

export type AnsiStyle =
  | "bold"
  | "dim"
  | "reset";

export interface Ansi256Color {
  code: number;
}

const colorCodes: Record<AnsiColor, string> = {
  black: "\x1b[30m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  gray: "\x1b[90m"
};

const styleCodes: Record<AnsiStyle, string> = {
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  reset: "\x1b[0m"
};

export const ansiReset = styleCodes.reset;

export function colorize(
  text: string,
  color: AnsiColor,
  enabled = true,
  styles: AnsiStyle[] = []
): string {
  if (!enabled) {
    return text;
  }

  const prefix = [
    ...styles.filter(style => style !== "reset").map(style => styleCodes[style]),
    colorCodes[color]
  ].join("");

  return `${prefix}${text}${ansiReset}`;
}

export function colorize256(
  text: string,
  color: Ansi256Color,
  enabled = true,
  styles: AnsiStyle[] = []
): string {
  if (!enabled) {
    return text;
  }

  const normalizedCode = Math.max(0, Math.min(255, Math.trunc(color.code)));
  const prefix = [
    ...styles.filter(style => style !== "reset").map(style => styleCodes[style]),
    `\x1b[38;5;${normalizedCode}m`
  ].join("");

  return `${prefix}${text}${ansiReset}`;
}

export function styleText(text: string, styles: AnsiStyle[], enabled = true): string {
  if (!enabled || styles.length === 0) {
    return text;
  }

  const prefix = styles.filter(style => style !== "reset").map(style => styleCodes[style]).join("");
  return `${prefix}${text}${ansiReset}`;
}
