import frida from "frida";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const projectRoot = process.cwd();
const bridgePackages = ["frida-java-bridge", "frida-objc-bridge"];
const compiler = new frida.Compiler();
const diagnostics = [];
compiler.diagnostics.connect(items => diagnostics.push(...items));

let device;
let pid;
let session;
let script;
let failed = false;

try {
  const source = await buildSmokeAgent();
  if (diagnostics.length > 0) {
    throw new Error(diagnostics.map(formatDiagnostic).join("\n"));
  }

  device = await frida.getLocalDevice();
  pid = await device.spawn(targetArgv());
  session = await device.attach(pid);
  script = await session.createScript(source);
  script.message.connect(message => {
    if (message.type === frida.MessageType.Error) {
      console.error(message.stack ?? message.description);
    }
  });
  await script.load();
  await device.resume(pid);

  const results = await script.exports.runChecks();
  for (const result of results) {
    console.log(`${result.passed ? "PASS" : "FAIL"} ${result.name}${result.error === undefined ? "" : `: ${result.error}`}`);
    failed ||= !result.passed;
  }
} catch (error) {
  failed = true;
  console.error(`FAIL smoke runner: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await ignoreError(() => script?.unload());
  await ignoreError(() => session?.detach());
  if (device !== undefined && pid !== undefined) {
    await ignoreError(() => device.kill(pid));
  }
}

if (failed) {
  process.exitCode = 1;
}

function targetArgv() {
  return process.platform === "win32"
    ? ["C:\\Windows\\System32\\PING.EXE", "-n", "30", "127.0.0.1"]
    : ["/bin/sleep", "30"];
}

async function buildSmokeAgent() {
  const nodeModules = path.join(projectRoot, "node_modules");
  const linkedNodeModules = path.normalize(await realpath(nodeModules)) !== path.normalize(nodeModules);
  if (!linkedNodeModules) {
    return compile(projectRoot);
  }

  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "frida-kit-smoke-"));
  try {
    await Promise.all([
      cp(path.join(projectRoot, "src"), path.join(temporaryRoot, "src"), { recursive: true }),
      cp(path.join(projectRoot, "scripts", "smoke"), path.join(temporaryRoot, "scripts", "smoke"), { recursive: true }),
      ...bridgePackages.map(name =>
        cp(path.join(nodeModules, name), path.join(temporaryRoot, "node_modules", name), { recursive: true })),
      copyTextFile("package.json", temporaryRoot),
      copyTextFile("tsconfig.json", temporaryRoot)
    ]);
    // shortcut: only the bridge packages imported by src are staged; add any new package import here.
    return await compile(temporaryRoot);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

async function compile(root) {
  try {
    return await compiler.build("scripts/smoke/agent.ts", {
      projectRoot: root,
      outputFormat: "unescaped",
      bundleFormat: "esm",
      typeCheck: "full",
      sourceMaps: frida.SourceMaps.Omitted,
      compression: frida.JsCompression.None
    });
  } catch (error) {
    if (diagnostics.length > 0) {
      throw new Error(diagnostics.map(formatDiagnostic).join("\n"), { cause: error });
    }
    throw error;
  }
}

async function copyTextFile(name, destinationRoot) {
  await writeFile(path.join(destinationRoot, name), await readFile(path.join(projectRoot, name)));
}

function formatDiagnostic(diagnostic) {
  const location = diagnostic.file === undefined
    ? ""
    : `${diagnostic.file.path}:${diagnostic.file.line + 1n}:${diagnostic.file.character + 1n} `;
  return `${location}${diagnostic.category} TS${diagnostic.code}: ${diagnostic.text}`;
}

async function ignoreError(action) {
  try {
    await action();
  } catch {
    // Cleanup is best-effort so the original smoke result is preserved.
  }
}
