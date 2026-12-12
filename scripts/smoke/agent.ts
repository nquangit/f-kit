import { quickCommands } from "./fake-repl.js";
import {
  installReplApi,
  runAgent,
  type AgentModule
} from "../../src/index.js";

interface CheckResult {
  name: string;
  passed: boolean;
  error?: string;
}

interface NativeExportNode {
  address: NativePointer;
  trace(argCount?: number): InvocationListener | null;
}

let mainTeardowns = 0;
const mainContext = runAgent({ name: "smoke", logLevel: "error" }, [{
  name: "fake",
  setup() {
    return () => {
      mainTeardowns += 1;
    };
  }
}]);
const api = installReplApi(mainContext);
const mainExports = rpc.exports;
let publicExports: RpcExports;

function runChecks(): CheckResult[] {
  const results: CheckResult[] = [];
  let moduleName = "";
  let exportName = "";
  let exportNode: NativeExportNode | null = null;

  check(results, "runAgent stop and late teardown", () => {
    let teardowns = 0;
    const context = runAgent({ name: "smoke-stop", logLevel: "error" }, [fakeModule(() => teardowns += 1)]);
    context.stop();
    assert(teardowns === 1, "module teardown did not run once on stop()");
    context.addTeardown(() => teardowns += 1);
    assert(Number(teardowns) === 2, "addTeardown() after stop() did not run immediately");
    rpc.exports = publicExports;
  });

  check(results, "installReplApi surface", () => {
    assert((globalThis as { $fk?: unknown }).$fk === api, "installReplApi did not create globalThis.$fk");
    const expected = ["help", "state", "mods", "classes", "unhookAll", "native", "jni", "fileIo"];
    for (const key of expected) {
      assert(key in api, `missing $fk.${key}`);
    }
    api.state();
  });

  check(results, "native module and export browser", () => {
    const module = Process.enumerateModules().find(item => nativeModulePattern().test(item.name));
    assert(module !== undefined, "native C runtime module not found");
    moduleName = module.name;
    const moduleKey = completionKey(moduleName);
    assert(Object.getOwnPropertyNames(api.mods).includes(moduleKey), `${moduleName} missing from $fk.mods`);

    const nativeExport = module.enumerateExports().find(item =>
      item.type === "function" && item.name.toLowerCase() === "sleep"
    ) ?? module.enumerateExports().find(item => item.type === "function");
    assert(nativeExport !== undefined, `no function export found in ${moduleName}`);
    exportName = nativeExport.name;
    const moduleNode = api.mods[moduleKey] as Record<string, unknown>;
    exportNode = moduleNode[completionKey(exportName)] as NativeExportNode;
    assert(exportNode.address instanceof NativePointer, `${moduleName}!${exportName} address is not a NativePointer`);
  });

  check(results, "native trace and unhookAll", () => {
    assert(exportNode !== null, "native export was not selected");
    const listener = exportNode.trace(0);
    assert(listener !== null && typeof listener.detach === "function", "trace() did not return a listener");
    assert(api.unhookAll() > 0, "unhookAll() did not remove the trace listener");
  });

  check(results, "mods toJSON stays small", () => {
    const summary = JSON.parse(JSON.stringify(api.mods)) as Record<string, unknown>;
    assert(typeof summary.modules === "number", "mods summary has no module count");
    assert(Object.keys(summary).length <= 3, "mods summary expanded the browse tree");
  });

  check(results, "classes browser without Java", () => {
    Object.getOwnPropertyNames(api.classes);
  });

  check(results, "quick commands", () => {
    const mods = invoke("mods") as string[];
    assert(mods.includes(moduleName), ".mods did not list the selected module");
    const exports = invoke("exports", moduleName) as string[];
    assert(exports.some(item => item.startsWith(`${exportName} `)), ".exports did not list the selected export");
    assert(String(invoke("trace", moduleName, exportName, "0")).startsWith("tracing "), ".trace did not attach");
    assert(parseInt(String(invoke("unhook")), 10) > 0, ".unhook did not remove the trace");
  });

  check(results, "rpc unload calls stop", () => {
    mainExports.unload();
    assert(mainTeardowns === 1, "rpc unload did not run the module teardown");
  });

  check(results, "rpc dispose calls stop", () => {
    let teardowns = 0;
    runAgent({ name: "smoke-dispose", logLevel: "error" }, [fakeModule(() => teardowns += 1)]);
    rpc.exports.dispose();
    assert(teardowns === 1, "rpc dispose did not run the module teardown");
    rpc.exports = publicExports;
  });

  return results;
}

publicExports = {
  ...mainExports,
  runChecks
};
rpc.exports = publicExports;

function fakeModule(teardown: () => void): AgentModule {
  return {
    name: "fake",
    setup() {
      return teardown;
    }
  };
}

function check(results: CheckResult[], name: string, fn: () => void): void {
  try {
    fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({
      name,
      passed: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function invoke(name: string, ...args: string[]): unknown {
  const command = quickCommands.get(name);
  assert(command !== undefined, `quick command .${name} was not registered`);
  return command.onInvoke(...args);
}

function completionKey(name: string): string {
  const key = name.replace(/[^\w$]/g, "_");
  return /^\d/.test(key) ? `_${key}` : key;
}

function nativeModulePattern(): RegExp {
  if (Process.platform === "windows") {
    return /kernel32/i;
  }
  if (Process.platform === "darwin") {
    return /libSystem/i;
  }
  return /libc(?:\.|$)/i;
}

