import frida from "frida";
import { existsSync, watch as watchFile } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const mode = process.argv[2] ?? "release";
if (!new Set(["release", "debug", "watch"]).has(mode)) {
  throw new Error(`Unsupported build mode: ${mode}`);
}

const projectRoot = process.cwd();
const defaultEntrypoint = "agent/index.ts";
const simpleKitImport = "../src/index.js";
const entrypoint = path.resolve(projectRoot, process.argv[3] ?? defaultEntrypoint);
if (!existsSync(entrypoint)) {
  throw new Error(`Agent entrypoint not found: ${entrypoint}`);
}

const debug = mode !== "release";
const watching = mode === "watch";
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

if (watching && !isLegacyJavaScript(entrypoint)) {
  compiler.output.connect(bundle => {
    void writeBundle(bundle);
  });
  await compiler.watch(relativeToProject(entrypoint), compilerOptions(typeCheckMode(entrypoint)));
} else if (watching) {
  await buildLegacyJavaScript();
  console.log(`Watching ${relativeToProject(entrypoint)}`);

  let timer = null;
  const watcher = watchFile(entrypoint, () => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void buildLegacyJavaScript().catch(reportBuildError);
    }, 75);
  });

  await new Promise(resolve => {
    const stop = () => {
      watcher.close();
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
} else if (isLegacyJavaScript(entrypoint)) {
  await buildLegacyJavaScript();
} else {
  const bundle = await compiler.build(
    relativeToProject(entrypoint),
    compilerOptions(typeCheckMode(entrypoint))
  );
  await writeBundle(bundle);
}

async function buildLegacyJavaScript() {
  const source = await readFile(entrypoint, "utf8");
  const temporaryDir = path.join(projectRoot, ".frida-build");
  const temporaryEntry = path.join(temporaryDir, "legacy-entry.mjs");
  const virtualName = `/${relativeToProject(entrypoint).replace(/\\/g, "/")}`;

  await mkdir(temporaryDir, { recursive: true });
  await writeFile(temporaryEntry, renderLegacyBootstrap(source, virtualName), "utf8");

  try {
    const bundle = await compiler.build(relativeToProject(temporaryEntry), compilerOptions("none"));
    await writeBundle(bundle);
  } finally {
    await rm(temporaryEntry, { force: true });
  }
}

function renderLegacyBootstrap(source, virtualName) {
  return `import { Java, ObjC, createSimpleApi } from ${JSON.stringify(simpleKitImport)};

const runtimeSymbol = Symbol.for("cinna.frida-kit.legacy-runtime");
const previousRuntimeDescriptor = Object.getOwnPropertyDescriptor(globalThis, runtimeSymbol);
const runtime = {
  Java,
  ObjC,
  FridaKit: createSimpleApi()
};
const wrappedSource = [
  "(function (Java, ObjC, FridaKit) {",
  ${JSON.stringify(source)},
  "\\n}).call(globalThis, globalThis[Symbol.for(\\\"cinna.frida-kit.legacy-runtime\\\")].Java, globalThis[Symbol.for(\\\"cinna.frida-kit.legacy-runtime\\\")].ObjC, globalThis[Symbol.for(\\\"cinna.frida-kit.legacy-runtime\\\")].FridaKit);"
].join("\\n");

try {
  Object.defineProperty(globalThis, runtimeSymbol, {
    value: runtime,
    configurable: true
  });
  Script.evaluate(${JSON.stringify(virtualName)}, wrappedSource);
} catch (error) {
  console.error("Failed to evaluate legacy Frida script", error);
  throw error;
} finally {
  if (previousRuntimeDescriptor === undefined) {
    delete globalThis[runtimeSymbol];
  } else {
    Object.defineProperty(globalThis, runtimeSymbol, previousRuntimeDescriptor);
  }
}
`;
}

function compilerOptions(typeCheck) {
  return {
    projectRoot,
    outputFormat: "unescaped",
    bundleFormat: "esm",
    typeCheck,
    sourceMaps: debug ? frida.SourceMaps.Included : frida.SourceMaps.Omitted,
    compression: debug ? frida.JsCompression.None : frida.JsCompression.Terser
  };
}

async function writeBundle(bundle) {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, bundle, "utf8");
  console.log(`Wrote ${output} (${bundle.length} bytes)`);
}

function isLegacyJavaScript(filePath) {
  return path.extname(filePath).toLowerCase() === ".js";
}

function typeCheckMode(filePath) {
  return new Set([".ts", ".mts", ".cts"]).has(path.extname(filePath).toLowerCase())
    ? "full"
    : "none";
}

function relativeToProject(filePath) {
  const relative = path.relative(projectRoot, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Agent entrypoint must be inside the project: ${filePath}`);
  }
  return relative;
}

function reportBuildError(error) {
  console.error(error instanceof Error ? error.message : String(error));
}
