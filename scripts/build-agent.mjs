import frida from "frida";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const mode = process.argv[2] ?? "release";
const debug = mode === "debug";
const output = debug ? "dist/agent.debug.js" : "dist/agent.js";

const compiler = new frida.Compiler();

compiler.diagnostics.connect(diagnostics => {
  for (const diagnostic of diagnostics) {
    const location = diagnostic.file === undefined
      ? ""
      : `${diagnostic.file.path}:${diagnostic.file.line + 1n}:${diagnostic.file.character + 1n} `;
    console.log(`${location}${diagnostic.category} TS${diagnostic.code}: ${diagnostic.text}`);
  }
});

const bundle = await compiler.build("agent/index.ts", {
  projectRoot: process.cwd(),
  outputFormat: "unescaped",
  bundleFormat: "esm",
  typeCheck: "full",
  sourceMaps: debug ? frida.SourceMaps.Included : frida.SourceMaps.Omitted,
  compression: debug ? frida.JsCompression.None : frida.JsCompression.Terser
});

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, bundle, "utf8");
console.log(`Wrote ${output} (${bundle.length} bytes)`);
