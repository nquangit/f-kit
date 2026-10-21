import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";

const devStrategy = "direct";
const directEntrypoint = "agent/index.ts";
const forwardedArgs = process.argv.slice(2);
const fridaBinary = process.env.FRIDA_BINARY ?? "frida";
const projectRoot = process.cwd();
const children = new Set();
let stopping = false;

if (devStrategy === "bundle") {
  const build = spawnProcess(process.execPath, ["scripts/build-agent.mjs", "debug"]);
  const buildCode = await waitForExit(build);
  if (buildCode !== 0) {
    process.exitCode = buildCode;
  } else {
    const watcher = spawnProcess(process.execPath, ["scripts/build-agent.mjs", "watch"]);
    const frida = spawnProcess(fridaBinary, ["-l", "dist/agent.debug.js", ...forwardedArgs]);
    await supervise(frida, watcher);
  }
} else {
  const frida = spawnProcess(fridaBinary, ["-l", directEntrypoint, ...forwardedArgs]);
  process.exitCode = await waitForExit(frida);
}

function spawnProcess(command, args) {
  const child = spawn(command, args, {
    cwd: projectRoot,
    env: process.env,
    shell: false,
    stdio: "inherit"
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  child.once("error", error => {
    console.error(`Failed to start ${path.basename(command)}: ${error.message}`);
  });
  return child;
}

function waitForExit(child) {
  return new Promise(resolve => {
    child.once("error", () => resolve(1));
    child.once("exit", code => resolve(code ?? 1));
  });
}

async function supervise(frida, watcher) {
  const winner = await Promise.race([
    waitForExit(frida).then(code => ({ source: "frida", code })),
    waitForExit(watcher).then(code => ({ source: "watcher", code }))
  ]);

  stopChildren(winner.source === "frida" ? watcher : frida);
  process.exitCode = winner.code;
}

function stopChildren(...selected) {
  if (stopping) {
    return;
  }
  stopping = true;
  const targets = selected.length > 0 ? selected : [...children];
  for (const child of targets) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
}

process.once("SIGINT", () => stopChildren());
process.once("SIGTERM", () => stopChildren());
