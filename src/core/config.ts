import { LogLevel, type LogLevelName } from "./logger.js";

export interface AgentConfig {
  name?: string;
  logLevel?: LogLevelName;
  mirrorLogsToHost?: boolean;
  runtime?: Record<string, unknown>;
  waitForParameters?: boolean | number;
}

export interface RuntimeInfo {
  arch: string;
  platform: string;
  pointerSize: number;
  codeSigningPolicy: string;
  pageSize: number;
}

export const defaultAgentConfig: Required<AgentConfig> = {
  name: "cinna-frida-kit",
  logLevel: LogLevel.Info,
  mirrorLogsToHost: false,
  runtime: {},
  waitForParameters: false
};

export function resolveAgentConfig(config: AgentConfig = {}): Required<AgentConfig> {
  return {
    ...defaultAgentConfig,
    ...config,
    runtime: {
      ...defaultAgentConfig.runtime,
      ...config.runtime
    }
  };
}

export function getRuntimeInfo(): RuntimeInfo {
  return {
    arch: Process.arch,
    platform: Process.platform,
    pointerSize: Process.pointerSize,
    codeSigningPolicy: Process.codeSigningPolicy,
    pageSize: Process.pageSize
  };
}
