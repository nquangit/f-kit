import {
  Java,
  runAgent,
  type AgentModule,
  type AgentContext,
  getRuntimeInfo,
  installReplApi,
  withJava
} from "../src/index.js";
import { agentConfig, bypassSslConfig } from "./config.js";
import { createBypassSslModule } from "./modules/bypass-ssl.js";

const runtimeModule: AgentModule = {
  name: "runtime-info",
  setup(context: AgentContext) {
    context.setState("fridaRuntime", getRuntimeInfo());
    context.logger.info("runtime captured", getRuntimeInfo());
  }
};

const androidModule: AgentModule = {
  name: "android-java",
  setup(context: AgentContext) {
    context.setState("javaAvailable", Java.available);

    if (!Java.available) {
      context.logger.info("Java VM not available; Android helpers remain idle");
      return;
    }

    withJava(() => {
      context.logger.info("Java VM ready", {
        available: Java.available,
        androidVersion: Java.androidVersion
      });
    }, { logger: context.logger });
  }
};

const context = runAgent(agentConfig, [
  runtimeModule,
  androidModule,
  createBypassSslModule(bypassSslConfig)
]);

installReplApi(context);


