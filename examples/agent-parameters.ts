import {
  LogLevel,
  mergeParameters,
  runAgent,
  type AgentModule
} from "../src/index.js";

interface ExampleConfig {
  host: string;
  port: number;
  targets: Array<{ host: string; port: number }>;
}

const defaults: ExampleConfig = {
  host: "127.0.0.1",
  port: 8080,
  targets: [{ host: "example.com", port: 443 }]
};

const parametersModule: AgentModule = {
  name: "parameters-example",
  setup(context) {
    const { proxy: config } = mergeParameters(
      { proxy: defaults },
      context.parameters,
      context.logger
    );
    context.setState("parametersExample", {
      config,
      stage: context.stage
    });
  }
};

runAgent({
  name: "parameters-example",
  logLevel: LogLevel.Debug,
  waitForParameters: true
}, [parametersModule]);
