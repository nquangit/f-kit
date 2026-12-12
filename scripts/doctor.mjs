import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const packageNames = ["frida", "frida-compile", "frida-java-bridge", "frida-objc-bridge"];

const [cli, devices, usbProcesses, packageVersions] = await Promise.all([
  run("frida", ["--version"]),
  run("frida-ls-devices", []),
  run("frida-ps", ["-U"]),
  Promise.all(packageNames.map(packageVersion))
]);

console.log(`frida CLI: ${cli.ok ? cli.output : `unavailable (${cli.error})`}`);
for (let index = 0; index < packageNames.length; index += 1) {
  console.log(`${packageNames[index]} package: ${packageVersions[index]}`);
}
console.log(`frida-ls-devices: ${probeStatus(devices)}`);
console.log(`frida-ps -U: ${probeStatus(usbProcesses)}`);
console.log("frida-server: not queried (the CLI probes do not expose a reliable server version)");

const cliVersion = cli.ok ? majorMinor(cli.output) : null;
const packageVersionNumber = majorMinor(packageVersions[0]);
if (cliVersion !== null && packageVersionNumber !== null && cliVersion !== packageVersionNumber) {
  console.warn(`WARNING: frida CLI ${cliVersion} and frida package ${packageVersionNumber} differ`);
}

async function run(command, args) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: 4500,
      windowsHide: true
    });
    return { ok: true, output: String(stdout || stderr).trim() };
  } catch (error) {
    const detail = error instanceof Error ? error.message.split(/\r?\n/, 1)[0] : String(error);
    return { ok: false, output: "", error: detail };
  }
}

async function packageVersion(name) {
  const metadata = JSON.parse(await readFile(
    path.join(process.cwd(), "node_modules", name, "package.json"),
    "utf8"
  ));
  return metadata.version;
}

function probeStatus(result) {
  return result.ok ? "available" : `unavailable (${result.error})`;
}

function majorMinor(version) {
  return version.match(/\d+\.\d+/)?.[0] ?? null;
}
