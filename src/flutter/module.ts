import type { AgentModule } from "../core/agent.js";
import { startFlutterBurp, type FlutterBurpTarget } from "./burp.js";

export interface FlutterBurpModuleConfig {
  enabled?: boolean;
  burpHost: string;
  burpPort: number;
  targets: FlutterBurpTarget[];
}

export function createFlutterBurpModule(config: FlutterBurpModuleConfig): AgentModule {
  return {
    name: "flutter-burp",
    enabled: config.enabled ?? true,
    setup(context) {
      const listeners = startFlutterBurp({
        burpHost: config.burpHost,
        burpPort: config.burpPort,
        targets: config.targets,
        logger: context.logger
      });

      return () => {
        for (const listener of listeners) {
          listener.detach();
        }
        context.logger.info("Flutter Burp listeners detached", { count: listeners.length });
      };
    }
  };
}
