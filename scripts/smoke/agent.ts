import { quickCommands } from "./fake-repl.js";
import {
  ObjC,
  createIosJailbreakBypassModule,
  createIosSslPinningBypassModule,
  createPathMatcher,
  defaultIosJailbreakPaths,
  installReplApi,
  isAppNativeModule,
  isSandboxEscapePath,
  parseObjCTypeEncoding,
  runAgent,
  type AgentModule
} from "../../src/index.js";
import { objcMethodKey } from "../../src/repl-browse.js";
import { formatSigned64 } from "../../src/repl-format.js";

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

async function runChecks(): Promise<CheckResult[]> {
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
    const expected = ["help", "state", "mods", "classes", "objc", "unhookAll", "native", "jni", "fileIo", "ios"];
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

  check(results, "iOS REPL helpers without ObjC", () => {
    assert(!ObjC.available, "smoke target unexpectedly has an Objective-C runtime");
    assert(api.ios.info() === null, "ios.info() should be null without ObjC");
    assert(api.ios.classes().length === 0, "ios.classes() should be empty without ObjC");
    assert(Object.getOwnPropertyNames(api.objc).length === 0, "$fk.objc should be empty without ObjC");
    let threw = false;
    try {
      api.ios.hook("NSObject", "- description", {});
    } catch {
      threw = true;
    }
    assert(threw, "ios.hook() should throw without ObjC");
  });

  await checkAsync(results, "iOS modules idle without ObjC", async () => {
    const context = runAgent({ name: "smoke-ios", logLevel: "error" }, [
      createIosSslPinningBypassModule({ delayMs: 0 }),
      createIosJailbreakBypassModule({ delayMs: 0 })
    ]);
    rpc.exports = publicExports;
    const modules = context.state.values.modules as string[];
    assert(modules.includes("ios-ssl-pinning-bypass"), "iOS SSL module did not load");
    assert(modules.includes("ios-jailbreak-bypass"), "iOS jailbreak module did not load");
    // Let the delayed setup reach its no-ObjC branch before stopping.
    await new Promise(resolve => setTimeout(resolve, 50));
    const ssl = context.state.values.iosSslPinningBypass as { status?: string } | undefined;
    const jailbreak = context.state.values.iosJailbreakBypass as { status?: string } | undefined;
    assert(ssl?.status === "idle", "iOS SSL module did not reach its idle branch");
    assert(jailbreak?.status === "idle", "iOS jailbreak module did not reach its idle branch");
    context.stop();
  });

  check(results, "jailbreak path matcher", () => {
    const hidden = createPathMatcher(defaultIosJailbreakPaths);
    assert(hidden("/Applications/Cydia.app"), "exact path not hidden");
    assert(hidden("/applications//cydia.app/Info.plist"), "child path with case/slash variation not hidden");
    assert(hidden("/var/jb/usr/bin/su"), "rootless jailbreak prefix not hidden");
    assert(!hidden("/Applications/CydiaX.app"), "sibling path wrongly hidden");
    assert(!hidden("/bin/shell"), "prefix without a path boundary wrongly hidden");
    assert(!hidden("/private/var/mobile/Containers/Data/Application/X/tmp/a"), "app path wrongly hidden");
    assert(hidden("/var/stash"), "/var form of a /private/var entry not hidden");
    assert(hidden("/private/var/binpack"), "/private/var form of a /var entry not hidden");
    assert(hidden("/Applications/./Cydia.app"), "dot segment not resolved");
    assert(hidden("/Applications/Foo/../Cydia.app"), "dot-dot segment not resolved");
  });

  check(results, "sandbox escape detection", () => {
    assert(isSandboxEscapePath("/private/jailbreak.txt"), "/private probe not detected");
    assert(isSandboxEscapePath("/private//test.txt"), "duplicate slash probe not detected");
    assert(!isSandboxEscapePath("/private/var/mobile/Containers/Data/Application/X/Documents/a"), "app container flagged");
    assert(!isSandboxEscapePath("/private/var/containers/Bundle/Application/X/a"), "bundle container flagged");
    assert(!isSandboxEscapePath("/var/mobile/Containers/Data/Application/X/a"), "/var app container flagged");
    assert(!isSandboxEscapePath("/private/var/mobile/Containers/Shared/AppGroup/X/a"), "app group flagged");
    assert(!isSandboxEscapePath("/Users/u/Library/Developer/CoreSimulator/Devices/D/data/Containers/Data/Application/X/a"), "simulator container flagged");
    assert(isSandboxEscapePath("/var/mobile/jb.txt"), "/var/mobile probe not detected");
    assert(isSandboxEscapePath("/tmp/jb.txt"), "/tmp probe not detected");
    assert(isSandboxEscapePath("/var/mobile/Containers/Data/Application/X/../../../../jb.txt"), "dot-dot escape not detected");
    assert(!isSandboxEscapePath("relative.txt"), "relative path flagged");
    assert(!isSandboxEscapePath("/dev/null"), "/dev path flagged");
  });

  check(results, "ObjC type encoding parser", () => {
    const expect = (types: string, parts: string[]) => {
      const actual = parseObjCTypeEncoding(types);
      assert(JSON.stringify(actual) === JSON.stringify(parts), `${types} -> ${JSON.stringify(actual)}`);
    };
    expect("B24@0:8@16", ["B", "@", ":", "@"]);
    expect("v40@0:8@16@?24@\"NSString\"32", ["v", "@", ":", "@", "@?", "@\"NSString\""]);
    expect("v48@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16", ["v", "@", ":", "{CGRect={CGPoint=dd}{CGSize=dd}}"]);
    expect("r^v24@0:8^{__SecTrust=}16", ["r^v", "@", ":", "^{__SecTrust=}"]);
    expect("v32@0:8@?<v@?@\"NSError\">16q24", ["v", "@", ":", "@?<v@?@\"NSError\">", "q"]);
  });

  check(results, "signed 64-bit formatting", () => {
    if (Process.pointerSize !== 8) {
      return;
    }
    assert(formatSigned64(ptr("0xffffffffffffffff")) === "-1", "-1 misformatted");
    assert(formatSigned64(ptr("0x8000000000000000")) === "-9223372036854775808", "INT64_MIN misformatted");
    assert(formatSigned64(ptr("0x7fffffffffffffff")) === "9223372036854775807", "INT64_MAX misformatted");
    assert(formatSigned64(ptr(42)) === "42", "42 misformatted");
  });

  check(results, "objc completion keys", () => {
    assert(objcMethodKey("- fileExistsAtPath:isDirectory:") === "fileExistsAtPath_isDirectory_", "instance key");
    assert(objcMethodKey("+ defaultManager") === "$defaultManager", "class key");
  });

  check(results, "iOS app module paths", () => {
    const appBinary = { name: "MyApp", path: "/private/var/containers/Bundle/Application/1234/MyApp.app/MyApp" };
    const framework = { name: "Lib", path: "/var/containers/Bundle/Application/1234/MyApp.app/Frameworks/Lib.framework/Lib" };
    const gadget = { name: "FridaGadget.dylib", path: "/private/var/containers/Bundle/Application/1234/MyApp.app/Frameworks/FridaGadget.dylib" };
    const system = { name: "Foundation", path: "/System/Library/Frameworks/Foundation.framework/Foundation" };
    const tweak = { name: "ellekit", path: "/var/jb/usr/lib/libellekit.dylib" };
    assert(isAppNativeModule(appBinary), "app binary not app-owned");
    assert(isAppNativeModule(framework), "embedded framework not app-owned");
    assert(!isAppNativeModule(gadget), "Frida gadget counted as app-owned");
    assert(!isAppNativeModule(system), "system framework counted as app-owned");
    assert(!isAppNativeModule(tweak), "jailbreak tweak counted as app-owned");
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

async function checkAsync(results: CheckResult[], name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({
      name,
      passed: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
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

