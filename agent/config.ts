import { LogLevel, type AgentConfig } from "../src/index.js";
import type { BypassSslConfig } from "./modules/bypass-ssl.js";

export const agentConfig: AgentConfig = {
  name: "cinna-frida-kit-agent",
  logLevel: LogLevel.Debug,
  mirrorLogsToHost: false,
  waitForParameters: true,
  runtime: {
    template: "library-plus-agent",
    bridgePolicy: "explicit-frida-17"
  }
};

export const bypassSslConfig: BypassSslConfig = {
  enabled: true,
  flutterBurp: {
    enabled: true,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [
      { host: "example.com", port: 443 }
    ]
  },
  securityDetector: {
    enabled: true,
    className: "com.example.security.Detector",
    methodName: "f",
    returnClassName: "java.util.HashMap"
  }
};
