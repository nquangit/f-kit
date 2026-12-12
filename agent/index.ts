import {
  Java,
  ObjC,
  getIosAppInfo,
  runAgent,
  type AgentModule,
  type AgentContext,
  getRuntimeInfo,
  installReplApi,
  mergeParameters,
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

const iosModule: AgentModule = {
  name: "ios-objc",
  setup(context: AgentContext) {
    context.setState("objcAvailable", ObjC.available);

    if (!ObjC.available) {
      context.logger.info("Objective-C runtime not available; iOS helpers remain idle");
      return;
    }

    context.logger.info("Objective-C runtime ready", getIosAppInfo(context.logger));
  }
};

const bypassSslModule: AgentModule = {
  name: "bypass-ssl",
  setup(context) {
    const { bypassSsl: config } = mergeParameters(
      { bypassSsl: bypassSslConfig },
      context.parameters,
      context.logger
    );
    context.setState("bypassSslConfig", config);

    const module = createBypassSslModule(config);
    if (module.enabled === false) {
      context.logger.debug("module disabled by parameters");
      return;
    }
    return module.setup(context);
  }
};

const context = runAgent(agentConfig, [
  runtimeModule,
  androidModule,
  iosModule,
  bypassSslModule
]);

installReplApi(context);


