#!/usr/bin/env node
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kitPackage = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
const kitScope = kitPackage.name.split("/")[0];

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}

const targetDir = path.resolve(process.cwd(), options.targetDir ?? ".");
const projectName = options.name ?? sanitizePackageName(path.basename(targetDir) || "frida-agent");
const kitPath = path.resolve(options.kitPath ?? packageRoot);
const created = [];
const updated = [];
const skipped = [];

await mkdir(targetDir, { recursive: true });

await writeProjectPackageJson(targetDir, projectName, kitPath, options);
await writeTextFile(path.join(targetDir, "tsconfig.json"), renderTsconfig(options.mode), options.force);
await writeGitignore(path.join(targetDir, ".gitignore"), options.force);
if (options.link === "registry") {
  // Scope mapping only; the read:packages token belongs in the user-level ~/.npmrc, never in the project.
  await writeTextFile(path.join(targetDir, ".npmrc"), `${kitScope}:registry=https://npm.pkg.github.com\n`, options.force);
}
await writeTextFile(path.join(targetDir, "README.md"), renderReadme(projectName, options.mode), options.force);

if (options.mode === "simple") {
  await writeTextFile(path.join(targetDir, "agent", "main.js"), renderSimpleAgent(projectName), options.force);
  await writeTextFile(path.join(targetDir, "agent", "globals.d.ts"), renderSimpleGlobals(), options.force);
  await writeTextFile(path.join(targetDir, "examples", "android-method-hook.js"), renderSimpleAndroidExample(), options.force);
} else {
  await writeTextFile(path.join(targetDir, "agent", "config.ts"), renderAgentConfig(projectName), options.force);
  await writeTextFile(path.join(targetDir, "agent", "index.ts"), renderAgentIndex(options.mode), options.force);
  await writeTextFile(path.join(targetDir, "agent", "globals.d.ts"), renderStructuredGlobals(), options.force);
  if (options.mode === "combined") {
    await writeTextFile(path.join(targetDir, "agent", "scratch.js"), renderScratchAgent(), options.force);
  }
  await writeTextFile(path.join(targetDir, "examples", "android-method-hook.ts"), renderAndroidExample(), options.force);
  await writeTextFile(path.join(targetDir, "examples", "flutter-burp.ts"), renderFlutterExample(), options.force);
}

await writeTextFile(
  path.join(targetDir, "scripts", "build-agent.mjs"),
  await renderBuildAgentScript(options.mode),
  options.force
);
await writeTextFile(
  path.join(targetDir, "scripts", "dev.mjs"),
  await renderDevScript(options.mode),
  options.force
);
await writeTextFile(
  path.join(targetDir, "docs", "PROJECT_SETUP.md"),
  renderProjectSetup(projectName, kitPath, options.mode),
  options.force
);
await copyDocs(targetDir, options.force);

if (options.install) {
  runNpmInstall(targetDir);
}

printSummary(targetDir, projectName, kitPath, options);

function parseArgs(args) {
  const parsed = {
    targetDir: null,
    name: null,
    force: false,
    install: false,
    help: false,
    link: "file",
    kitPath: null,
    mode: "combined"
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--install") {
      parsed.install = true;
    } else if (arg === "--no-install") {
      parsed.install = false;
    } else if (arg === "--name") {
      parsed.name = sanitizePackageName(requireArg(args, ++index, "--name"));
    } else if (arg.startsWith("--name=")) {
      parsed.name = sanitizePackageName(arg.slice("--name=".length));
    } else if (arg === "--link") {
      parsed.link = parseLinkMode(requireArg(args, ++index, "--link"));
    } else if (arg.startsWith("--link=")) {
      parsed.link = parseLinkMode(arg.slice("--link=".length));
    } else if (arg === "--kit-path") {
      parsed.kitPath = requireArg(args, ++index, "--kit-path");
    } else if (arg.startsWith("--kit-path=")) {
      parsed.kitPath = arg.slice("--kit-path=".length);
    } else if (arg === "--mode") {
      parsed.mode = parseMode(requireArg(args, ++index, "--mode"));
    } else if (arg.startsWith("--mode=")) {
      parsed.mode = parseMode(arg.slice("--mode=".length));
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (parsed.targetDir === null) {
      parsed.targetDir = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  return parsed;
}

function requireArg(args, index, optionName) {
  const value = args[index];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`${optionName} requires a value`);
  }
  return value;
}

function parseLinkMode(value) {
  if (value !== "file" && value !== "registry" && value !== "none") {
    throw new Error("--link must be file, registry or none");
  }
  return value;
}

function parseMode(value) {
  if (value !== "simple" && value !== "structured" && value !== "combined") {
    throw new Error("--mode must be simple, structured, or combined");
  }
  return value;
}

async function writeProjectPackageJson(projectDir, name, kitRoot, initOptions) {
  const packageJsonPath = path.join(projectDir, "package.json");
  const generated = createPackageJson(name, kitRoot, initOptions.link);

  if (!existsSync(packageJsonPath) || initOptions.force) {
    await writeTextFile(packageJsonPath, `${JSON.stringify(generated, null, 2)}\n`, true);
    return;
  }

  const existing = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const merged = {
    ...existing,
    type: existing.type ?? generated.type,
    private: existing.private ?? generated.private,
    scripts: {
      ...generated.scripts,
      ...existing.scripts
    },
    devDependencies: {
      ...generated.devDependencies,
      ...existing.devDependencies
    }
  };

  await writeFile(packageJsonPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  updated.push(relativeToTarget(packageJsonPath));
}

function createPackageJson(name, kitRoot, linkMode) {
  const devDependencies = {
    "@types/frida-gum": "^19.0.2",
    frida: "^17.11.0",
    "frida-compile": "^19.0.5",
    typescript: "^5.9.3"
  };

  if (linkMode === "file") {
    devDependencies[kitPackage.name] = `file:${toPosixPath(kitRoot)}`;
  } else if (linkMode === "registry") {
    devDependencies[kitPackage.name] = `^${kitPackage.version}`;
  }

  return {
    name,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      typecheck: "tsc -p tsconfig.json --noEmit",
      "build:agent": "node scripts/build-agent.mjs release",
      "build:agent:debug": "node scripts/build-agent.mjs debug",
      dev: "node scripts/dev.mjs",
      watch: "node scripts/build-agent.mjs watch"
    },
    devDependencies
  };
}

async function writeTextFile(filePath, content, force) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const existedBefore = existsSync(filePath);

  if (existedBefore && !force) {
    skipped.push(relativeToTarget(filePath));
    return;
  }

  await writeFile(filePath, content, "utf8");
  if (existedBefore) {
    updated.push(relativeToTarget(filePath));
  } else {
    created.push(relativeToTarget(filePath));
  }
}

async function writeGitignore(filePath, force) {
  const wantedLines = [
    "node_modules/",
    "dist/",
    "lib/",
    ".frida-build/",
    "*.log",
    "*.tmp",
    ".DS_Store",
    "Thumbs.db"
  ];

  if (!existsSync(filePath) || force) {
    await writeTextFile(filePath, `${wantedLines.join("\n")}\n`, true);
    return;
  }

  const current = await readFile(filePath, "utf8");
  const missing = wantedLines.filter(line => !current.split(/\r?\n/).includes(line));
  if (missing.length === 0) {
    skipped.push(relativeToTarget(filePath));
    return;
  }

  const suffix = current.endsWith("\n") ? "" : "\n";
  await writeFile(filePath, `${current}${suffix}${missing.join("\n")}\n`, "utf8");
  updated.push(relativeToTarget(filePath));
}

async function copyDocs(projectDir, force) {
  const sourceDocs = path.join(packageRoot, "docs");
  const targetDocs = path.join(projectDir, "docs");
  if (!existsSync(sourceDocs)) {
    return;
  }

  await mkdir(targetDocs, { recursive: true });
  const entries = await readdir(sourceDocs);
  for (const entry of entries) {
    const source = path.join(sourceDocs, entry);
    const sourceStat = await stat(source);
    if (!sourceStat.isFile() || !entry.endsWith(".md")) {
      continue;
    }

    const target = path.join(targetDocs, entry);
    const existedBefore = existsSync(target);
    if (existedBefore && !force) {
      skipped.push(relativeToTarget(target));
      continue;
    }

    await copyFile(source, target);
    if (existedBefore) {
      updated.push(relativeToTarget(target));
    } else {
      created.push(relativeToTarget(target));
    }
  }
}

function runNpmInstall(projectDir) {
  const result = process.platform === "win32"
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", "npm install"], {
        cwd: projectDir,
        stdio: "inherit",
        shell: false,
        env: process.env
      })
    : spawnSync("npm", ["install"], {
        cwd: projectDir,
        stdio: "inherit",
        shell: false,
        env: process.env
      });

  if (result.error !== undefined) {
    throw new Error(`npm install failed: ${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new Error(`npm install failed with exit code ${result.status ?? "unknown"}`);
  }
}

function renderTsconfig(mode) {
  const includesJavaScript = mode === "simple" || mode === "combined";
  return `${JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      lib: ["ES2022"],
      module: "Node16",
      moduleResolution: "Node16",
      strict: true,
      noEmit: true,
      types: ["frida-gum"],
      skipLibCheck: true,
      esModuleInterop: true,
      forceConsistentCasingInFileNames: true,
      isolatedModules: true,
      ...(includesJavaScript ? { allowJs: true, checkJs: false } : {}),
      ...(mode === "combined" ? { rootDir: ".", outDir: ".frida-build/types" } : {})
    },
    include: includesJavaScript
      ? ["agent/**/*", "examples/**/*"]
      : ["agent/**/*.ts", "examples/**/*.ts"],
    exclude: ["node_modules", "dist", "lib"]
  }, null, 2)}\n`;
}

function renderReadme(name, mode) {
  if (mode === "simple") {
    return `# ${name}

Frida 17+ Android/iOS JavaScript project initialized by @nquangit/f-kit in simple mode.

## Start Here

Edit agent/main.js. Normal Frida JavaScript can be pasted below the generated setup without imports or TypeScript conversion. Use FridaKit.start({...}) to configure logging, passive analysis, Android/iOS bypasses, TLS helpers, and Flutter/Burp in code.
The iOS options are \`iosSslPinningBypass\` and \`iosJailbreakBypass\`; both are disabled in the generated agent.

## Build

~~~powershell
npm install
npm run typecheck
npm run build:agent
npm run build:agent:debug
~~~

## Develop

Pass any Frida arguments after --. The simple-mode dev runner rebuilds the compatibility bundle and Frida reloads it automatically:

~~~powershell
npm run dev -- -U -f <package.name>
~~~

Once the prompt appears, type \`$fk.help()\` to list the on-demand REPL commands with descriptions and examples.
Use \`$fk.objc\` and \`$fk.ios\` for ObjC hooks, app info, classes, methods, and instances.

Build a different JavaScript file with the same compatibility wrapper:

~~~powershell
npm run build:agent -- examples/android-method-hook.js
~~~

## Load

~~~powershell
frida -U -f <package.name> -l dist/agent.js
~~~

For iOS, replace \`<package.name>\` with the target bundle ID.

## Files

- agent/main.js: plain JavaScript entrypoint and component configuration.
- agent/globals.d.ts: editor completion for the injected Java, ObjC, and FridaKit identifiers.
- scripts/build-agent.mjs: release/debug/watch builder and JavaScript compatibility wrapper.
- docs/PROJECT_SETUP.md: project-specific setup notes.
- docs/API_REFERENCE.md: full @nquangit/f-kit API reference.

For the advanced module-oriented scaffold, initialize with --mode structured.
`;
  }

  if (mode === "combined") {
    return `# ${name}

Frida 17+ Android/iOS combined project initialized by \`@nquangit/f-kit\`: the full structured TypeScript agent plus one plain JavaScript scratch file.

## Develop

Frida 17 compiles the TypeScript entrypoint directly and automatically reloads imported TypeScript and JavaScript dependencies. Every argument after \`--\` is forwarded unchanged to Frida:

\`\`\`powershell
npm install
npm run dev -- -U -f <package.name>
\`\`\`

Use \`agent/config.ts\` and \`agent/modules/\` for reusable structured code. Paste temporary JavaScript into \`agent/scratch.js\`; it is imported by the same agent and can optionally return a teardown function.
The generated \`iosSslPinningBypass\` and \`iosJailbreakBypass\` options are disabled by default.

At Frida's prompt, type \`$fk.help()\` for on-demand native, JNI, ObjC/iOS, state, and file-I/O commands.

## Production Build

\`\`\`powershell
npm run typecheck
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
\`\`\`

For iOS, use the target bundle ID as \`<package.name>\`.

## Files

- \`agent/config.ts\`: project config and target values.
- \`agent/index.ts\`: structured entrypoint and module composition.
- \`agent/globals.d.ts\`: type-only Frida console declarations for TypeScript tooling; it emits no runtime code.
- \`agent/scratch.js\`: the single plain-JavaScript scratch area.
- \`scripts/dev.mjs\`: direct TypeScript runner with Frida argument passthrough.
- \`scripts/build-agent.mjs\`: production/debug bundler.
`;
  }

  return `# ${name}

Frida 17+ Android/iOS TypeScript project initialized by \`@nquangit/f-kit\`.

## Build

\`\`\`powershell
npm install
npm run typecheck
npm run build:agent
npm run build:agent:debug
\`\`\`

## Develop

Frida 17 compiles the TypeScript entrypoint directly. Every argument after \`--\` is forwarded unchanged:

\`\`\`powershell
npm run dev -- -U -f <package.name>
\`\`\`

At Frida's prompt, type \`$fk.help()\` for on-demand native, JNI, ObjC/iOS, state, and file-I/O commands.

## Load

\`\`\`powershell
frida -U -f <package.name> -l dist/agent.js
\`\`\`

For iOS, use the target bundle ID as \`<package.name>\`.

## Default Analysis

Generated agents enable passive app analysis by default. They log process details, Android/iOS app metadata, app-owned native modules, thread entrypoints, and heuristic Java/ObjC/native indicators. Optional file-I/O monitoring, detection hooks, and Android/iOS bypasses are generated but disabled by default.
The iOS bypass options are \`iosSslPinningBypass\` and \`iosJailbreakBypass\`.

## Files

- \`agent/config.ts\`: project config and target values.
- \`agent/index.ts\`: default agent modules.
- \`agent/globals.d.ts\`: type-only Frida console declarations for TypeScript tooling; it emits no runtime code.
- \`scripts/build-agent.mjs\`: release/debug bundler using Frida Compiler.
- \`docs/PROJECT_SETUP.md\`: project-specific setup notes.
- \`docs/API_REFERENCE.md\`: \`@nquangit/f-kit\` API reference.
- \`docs/EXTENDING.md\`: guide for adding future helpers.
- \`docs/IMPLEMENTATION_GUIDE.md\`: upstream library implementation guide.
`;
}

function renderAgentConfig(name) {
  return `import {
  LogLevel,
  type AndroidCertRepinningConfig,
  type AndroidRootBypassConfig,
  type AndroidSslPinningBypassConfig,
  type AgentConfig,
  type DetectionHooksConfig,
  type FileIoMonitorConfig,
  type FlutterBurpModuleConfig,
  type IosJailbreakBypassConfig,
  type IosSslPinningBypassConfig,
  type PassiveAnalysisConfig
} from "@nquangit/f-kit";

export interface ProjectConfig {
  agent: AgentConfig;
  passiveAnalysis: PassiveAnalysisConfig;
  fileIo: FileIoMonitorConfig;
  detectionHooks: DetectionHooksConfig;
  rootBypass: AndroidRootBypassConfig;
  certRepinning: AndroidCertRepinningConfig;
  sslPinningBypass: AndroidSslPinningBypassConfig;
  iosSslPinningBypass: IosSslPinningBypassConfig;
  iosJailbreakBypass: IosJailbreakBypassConfig;
  flutterBurp: FlutterBurpModuleConfig;
}

export const projectConfig: ProjectConfig = {
  agent: {
    name: "${name}-agent",
    logLevel: LogLevel.Debug,
    mirrorLogsToHost: false,
    runtime: {
      project: "${name}"
    }
  },
  passiveAnalysis: {
    enabled: true,
    delayMs: 500,
    includeProcess: true,
    includeAndroid: true,
    includeIos: true,
    includeNativeModules: true,
    includeThreads: true,
    includeSignals: true,
    nativeModuleScope: "app",
    maxLogItems: 40,
    maxNativeSignals: 80,
    maxJavaClassSignals: 80,
    maxJavaMethodSignals: 80,
    scanNativeExports: false,
    scanNativeImports: false,
    scanNativeSymbols: false,
    scanJavaClasses: false,
    scanJavaMethods: false
  },
  fileIo: {
    enabled: false,
    java: true,
    native: true,
    captureData: false,
    maxCaptureBytes: 64,
    includeBacktrace: false,
    includePaths: [],
    excludePaths: ["/proc/self/fd/"],
    includeUnknownPaths: false,
    maxEvents: 1000,
    maxStoredEvents: 100,
    logEvents: true
  },
  detectionHooks: {
    enabled: false,
    root: true,
    debugger: true,
    ssl: true
  },
  rootBypass: {
    enabled: false,
    delayMs: 0,
    javaHooks: true,
    hotJavaHooks: false,
    nativeHooks: true
  },
  certRepinning: {
    enabled: false,
    certificatePath: "/data/local/tmp/cert-der.crt",
    delayMs: 0,
    certificateAlias: "ca"
  },
  sslPinningBypass: {
    enabled: false,
    delayMs: 0,
    trustAllSslContext: true,
    libraryHooks: true,
    webViewHooks: true,
    dynamicFallback: false
  },
  // iOS-only bypasses stay disabled until explicitly enabled.
  iosSslPinningBypass: {
    enabled: false,
    delayMs: 0,
    secTrustHooks: true,
    boringSslHooks: true,
    delegateHooks: true,
    libraryHooks: true
  },
  iosJailbreakBypass: {
    enabled: false,
    delayMs: 0,
    nativeHooks: true,
    hotNativeHooks: false,
    forkHook: true,
    dyldHooks: true,
    objcHooks: true
  },
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [
      { host: "example.com", port: 443 }
    ]
  }
};
`;
}

function renderAgentIndex(mode) {
  const combinedImports = mode === "combined"
    ? `  createLogger,\n`
    : "";
  const scratchImport = mode === "combined"
    ? `import { runScratch } from "./scratch.js";\n`
    : "";
  const runStatement = mode === "combined"
    ? `const context = runAgent(projectConfig.agent, modules);

installReplApi(context);

try {
  const teardown = runScratch({
    Java,
    ObjC,
    agent: context,
    log: createLogger(\`${"${context.config.name}"}:scratch\`)
  });
  if (typeof teardown === "function") {
    context.addTeardown(teardown);
  }
} catch (error) {
  context.logger.error("scratch script failed", error);
}`
    : `const context = runAgent(projectConfig.agent, modules);

installReplApi(context);`;

  return `/// <reference path="./globals.d.ts" />

import {
  Java,
  ObjC,
  createAndroidCertRepinningModule,
  createAndroidRootBypassModule,
  createAndroidSslPinningBypassModule,
  createDetectionHooksModule,
  createFileIoMonitorModule,
${combinedImports}  createFlutterBurpModule,
  createIosJailbreakBypassModule,
  createIosSslPinningBypassModule,
  createPassiveAnalysisModule,
  getRuntimeInfo,
  installReplApi,
  runAgent,
  withJava,
  withObjC,
  type AgentContext,
  type AgentModule
} from "@nquangit/f-kit";
import { projectConfig } from "./config.js";
${scratchImport}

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
      context.logger.info("ObjC runtime not available; iOS helpers remain idle");
      return;
    }

    withObjC(() => {
      context.logger.info("ObjC runtime ready", { available: ObjC.available });
    }, { logger: context.logger });
  }
};

const passiveAnalysisModule = createPassiveAnalysisModule(projectConfig.passiveAnalysis);
const detectionHooksModule = createDetectionHooksModule(projectConfig.detectionHooks);
const fileIoModule = createFileIoMonitorModule(projectConfig.fileIo);
const rootBypassModule = createAndroidRootBypassModule(projectConfig.rootBypass);
const certRepinningModule = createAndroidCertRepinningModule(projectConfig.certRepinning);
const sslPinningBypassModule = createAndroidSslPinningBypassModule(projectConfig.sslPinningBypass);
const iosSslPinningBypassModule = createIosSslPinningBypassModule(projectConfig.iosSslPinningBypass);
const iosJailbreakBypassModule = createIosJailbreakBypassModule(projectConfig.iosJailbreakBypass);
const flutterBurpModule = createFlutterBurpModule(projectConfig.flutterBurp);
const modules: AgentModule[] = [
  runtimeModule,
  androidModule,
  iosModule,
  passiveAnalysisModule,
  detectionHooksModule,
  fileIoModule,
  rootBypassModule,
  certRepinningModule,
  sslPinningBypassModule,
  iosSslPinningBypassModule,
  iosJailbreakBypassModule,
  flutterBurpModule
];

${runStatement}
`;
}

async function renderBuildAgentScript(mode) {
  const sourcePath = path.join(packageRoot, "scripts", "build-agent.mjs");
  const source = await readFile(sourcePath, "utf8");
  const defaultEntrypoint = mode === "simple" ? "agent/main.js" : "agent/index.ts";

  return source
    .replace(
      'const defaultEntrypoint = "agent/index.ts";',
      `const defaultEntrypoint = ${JSON.stringify(defaultEntrypoint)};`
    )
    .replace(
      'const simpleKitImport = "../src/index.js";',
      'const simpleKitImport = "@nquangit/f-kit";'
    );
}

async function renderDevScript(mode) {
  const sourcePath = path.join(packageRoot, "scripts", "dev.mjs");
  const source = await readFile(sourcePath, "utf8");
  const strategy = mode === "simple" ? "bundle" : "direct";

  return source.replace(
    'const devStrategy = "direct";',
    `const devStrategy = ${JSON.stringify(strategy)};`
  );
}

function renderSimpleAgent(name) {
  return `const agent = FridaKit.start({
  name: "${name}-agent",
  logging: {
    enabled: true,
    level: "debug",
    color: true,
    mirrorToHost: false
  },
  analyzer: {
    enabled: true,
    delayMs: 500,
    includeProcess: true,
    includeAndroid: true,
    includeIos: true,
    includeNativeModules: true,
    includeThreads: true,
    includeSignals: true,
    nativeModuleScope: "app",
    maxLogItems: 40,
    maxNativeSignals: 80,
    maxJavaClassSignals: 80,
    maxJavaMethodSignals: 80,
    scanNativeExports: false,
    scanNativeImports: false,
    scanNativeSymbols: false,
    scanJavaClasses: false,
    scanJavaMethods: false
  },
  fileIo: {
    enabled: false,
    java: true,
    native: true,
    captureData: false,
    maxCaptureBytes: 64,
    includeBacktrace: false,
    includePaths: [],
    excludePaths: ["/proc/self/fd/"],
    includeUnknownPaths: false,
    maxEvents: 1000,
    maxStoredEvents: 100,
    logEvents: true
  },
  detectionHooks: {
    enabled: false,
    root: true,
    debugger: true,
    ssl: true
  },
  rootBypass: {
    enabled: false,
    delayMs: 0,
    javaHooks: true,
    hotJavaHooks: false,
    nativeHooks: true
  },
  certRepinning: {
    enabled: false,
    certificatePath: "/data/local/tmp/cert-der.crt",
    delayMs: 0,
    certificateAlias: "ca"
  },
  sslPinningBypass: {
    enabled: false,
    delayMs: 0,
    trustAllSslContext: true,
    libraryHooks: true,
    webViewHooks: true,
    dynamicFallback: false
  },
  // iOS-only bypasses stay disabled until explicitly enabled.
  iosSslPinningBypass: {
    enabled: false,
    delayMs: 0,
    secTrustHooks: true,
    boringSslHooks: true,
    delegateHooks: true,
    libraryHooks: true
  },
  iosJailbreakBypass: {
    enabled: false,
    delayMs: 0,
    nativeHooks: true,
    hotNativeHooks: false,
    forkHook: true,
    dyldHooks: true,
    objcHooks: true
  },
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [
      { host: "example.com", port: 443 }
    ]
  },
  runtime: {
    project: "${name}"
  }
});

const log = agent.createLogger("main");
log.info("simple JavaScript agent ready");

// After the script loads, type $fk.help() directly in Frida's REPL.
// Examples: $fk.native.modules("app"), $fk.ios.info()

// Paste ordinary Frida JavaScript below this line. Existing scripts that call
// Java.perform() can be pasted unchanged; Java, ObjC, and FridaKit are provided by the builder.
`;
}

function renderSimpleGlobals() {
  return `// Type-only editor declarations. This file emits no runtime JavaScript.
export {};

declare global {
  const Java: typeof import("@nquangit/f-kit").Java;
  const ObjC: typeof import("@nquangit/f-kit").ObjC;
  const FridaKit: import("@nquangit/f-kit").SimpleApi;
  const $fk: import("@nquangit/f-kit").FridaKitReplApi;
}
`;
}

function renderStructuredGlobals() {
  return `// Type-only Frida declarations. This file emits no runtime JavaScript.
export {};

declare global {
  const ObjC: typeof import("@nquangit/f-kit").ObjC;
  const $fk: import("@nquangit/f-kit").FridaKitReplApi;
  const console: {
    log(...values: unknown[]): void;
    info(...values: unknown[]): void;
    warn(...values: unknown[]): void;
    error(...values: unknown[]): void;
  };
}
`;
}

function renderScratchAgent() {
  return `// This is the one plain-JavaScript scratch area in combined mode.
// Paste quick Frida experiments inside runScratch(). Keep reusable code in
// structured TypeScript modules and import those modules from agent/index.ts.

export function runScratch({ Java, ObjC, agent, log }) {
  log.info("combined JavaScript scratch ready");

  // For one-off analysis, type $fk.help() directly in Frida's REPL.
  // These REPL helpers do not run automatically.

  // Existing snippets can be pasted here, for example:
  // Java.perform(function () {
  //   const Target = Java.use("com.example.Target");
  //   log.info("Target loaded", { className: Target.$className });
  // });
  // ObjC.schedule(ObjC.mainQueue, function () { log.info("ObjC ready"); });

  // Optionally return a function; agent.stop() will call it during teardown.
  return undefined;
}
`;
}

function renderSimpleAndroidExample() {
  return `const agent = FridaKit.start({
  name: "android-method-hook",
  logging: { enabled: true, level: "debug" },
  analyzer: false,
  detectionHooks: false
});

const log = agent.createLogger("hook");

Java.perform(function () {
  const Target = Java.use("com.example.Target");

  Target.methodName.implementation = function () {
    log.info("Target.methodName called");
    return undefined;
  };
});
`;
}

function renderAndroidExample() {
  return `import { hookJavaMethod, withJava } from "@nquangit/f-kit/android";

export function installAndroidMethodHookExample(): void {
  withJava(() => {
    hookJavaMethod({
      className: "com.example.Target",
      methodName: "methodName",
      implementation() {
        return undefined;
      }
    });
  });
}
`;
}

function renderFlutterExample() {
  return `import { startFlutterBurp } from "@nquangit/f-kit/flutter";

export function installFlutterBurpExample(): InvocationListener[] {
  return startFlutterBurp({
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [
      { host: "example.com", port: 443 }
    ]
  });
}
`;
}

function renderProjectSetup(name, kitRoot, mode) {
  if (mode === "simple") {
    return `# ${name} Project Setup

This project was initialized by frida-new-project in simple JavaScript mode.

## Edit And Build

Put ordinary Frida JavaScript in agent/main.js. The build wrapper injects the Frida 17 bridges as Java and ObjC, plus the typed helper facade as FridaKit, before evaluating your script.

~~~powershell
npm install
npm run typecheck
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
~~~

On iOS, use the target bundle ID as \`<package.name>\`.

For edit-run development, pass all normal Frida arguments after --. The runner builds once, watches agent/main.js, and Frida auto-reloads dist/agent.debug.js:

~~~powershell
npm run dev -- -U -f <package.name>
~~~

Use npm run build:agent:debug for embedded source maps. To build another plain JavaScript file:

~~~powershell
npm run build:agent -- examples/android-method-hook.js
~~~

## Configure Components In Code

~~~js
const agent = FridaKit.start({
  name: "${name}-agent",
  logging: { enabled: true, level: "debug" },
  analyzer: { enabled: true, includeAndroid: true, includeIos: true },
  detectionHooks: { enabled: false, root: true, debugger: true, ssl: true },
  rootBypass: { enabled: false, javaHooks: true, nativeHooks: true },
  certRepinning: {
    enabled: false,
    certificatePath: "/data/local/tmp/cert-der.crt"
  },
  sslPinningBypass: {
    enabled: false,
    dynamicFallback: false
  },
  iosSslPinningBypass: { enabled: false },
  iosJailbreakBypass: { enabled: false },
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [{ host: "example.com", port: 443 }]
  }
});

const log = agent.createLogger("my-hook");
~~~

logging defaults to enabled. The analyzer, detection hooks, Android/iOS bypasses, TLS helpers, and Flutter Burp default to disabled when omitted. Use either certRepinning or sslPinningBypass for Android, not both. The dynamic SSL fallback remains disabled unless explicitly enabled.

The passive analyzer collects and logs information but does not change app behavior. Detection hooks are observe-only, call original implementations, and restore the Java overloads they still own when agent.stop() runs.

## Frida REPL Helpers

After the agent loads, type \`$fk.help()\` at Frida's prompt. Use \`$fk.objc.<Class>.<method>.trace()\` or \`$fk.ios\` for ObjC hooks, app info, classes, methods, and instances; \`.otrace\` and \`.classes\` provide quick commands. Hook and monitor helpers remain inactive until called.

## Paste Existing JavaScript

Existing scripts can be pasted below the generated setup, including scripts that already use Java or ObjC. Do not import either bridge; the compatibility wrapper supplies the same instances used by the kit.

## Library Link

The generated package.json links @nquangit/f-kit from:

~~~text
${kitRoot}
~~~

After changing the kit source, rebuild it before rebuilding this project:

~~~powershell
cd ${kitRoot}
npm run build:lib
cd -
npm run build:agent
~~~
`;
  }

  if (mode === "combined") {
    return `# ${name} Project Setup

This project was initialized in combined mode: it has the same structured, multi-file TypeScript architecture as structured mode, plus exactly one plain JavaScript scratch file at \`agent/scratch.js\`.

## Fast Development

Frida 17 compiles \`agent/index.ts\` directly. It watches the imported dependency graph, including \`agent/scratch.js\`, and reloads when a dependency changes. All arguments after \`--\` are forwarded unchanged to Frida:

\`\`\`powershell
npm install
npm run dev -- -U -f <package.name>
npm run dev -- -H 127.0.0.1:27042 -n <process.name> --runtime=v8
\`\`\`

Use \`agent/config.ts\` for logging, analysis, file-I/O, Android/iOS bypasses, TLS, and Flutter/Burp settings. Put reusable code in TypeScript modules. Put quick pasted snippets inside \`runScratch()\` in \`agent/scratch.js\`; it receives \`Java\`, \`ObjC\`, the running \`agent\` context, and \`log\`.

For one-off commands, type \`$fk.help()\` directly at Frida's prompt. Use \`$fk.objc\` and \`$fk.ios\` for ObjC/iOS work; quick commands include \`.otrace\` and \`.classes\`.

The generated \`iosSslPinningBypass\` and \`iosJailbreakBypass\` options are disabled by default. iOS modules remain idle when ObjC is unavailable, just as Android modules remain idle without Java.

Certificate re-pinning is disabled by default. Its \`certificatePath\` is on the target device and must be readable by the app process. It affects future Java \`SSLContext.init()\` calls, not native/Flutter TLS or every library-specific pinning implementation.

## Production Bundle

\`\`\`powershell
npm run typecheck
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
\`\`\`

On iOS, use the target bundle ID as \`<package.name>\`.

## Library Link

The generated package links \`@nquangit/f-kit\` from \`${kitRoot}\`. After changing the kit, run \`npm run build:lib\` there before rebuilding this project.
`;
  }

  return `# ${name} Project Setup

This project was initialized by \`frida-new-project\`.

## Build

\`\`\`powershell
npm install
npm run typecheck
npm run build:agent
npm run build:agent:debug
\`\`\`

## Fast Development

Frida 17 compiles and watches \`agent/index.ts\` directly. Every argument after \`--\` is forwarded unchanged:

\`\`\`powershell
npm run dev -- -U -f <package.name>
\`\`\`

## Load

\`\`\`powershell
frida -U -f <package.name> -l dist/agent.js
\`\`\`

## Default Passive Analysis

On iOS, use the target bundle ID as \`<package.name>\` in the load command above.

The generated agent enables \`projectConfig.passiveAnalysis\` by default. It logs process/runtime details, Android/iOS app metadata, app-owned native modules, thread entrypoints, and capped heuristic indicators. Set \`nativeModuleScope: "all"\` to include system modules. These are passive signals only; they do not change app behavior.

Type \`$fk.help()\` at Frida's prompt to see the on-demand REPL API. Use \`$fk.objc.<Class>.<method>.trace()\` and \`$fk.ios\` for ObjC/iOS work; quick commands include \`.otrace\` and \`.classes\`.

\`projectConfig.fileIo\` is generated with \`enabled: false\`. Enable it only while tracing file access; content capture and backtraces remain separately configurable and bounded.

\`projectConfig.detectionHooks\` is generated with \`enabled: false\`. If enabled, it installs universal observe-only hooks for root-ish file/process checks, debugger checks, and common SSL/TLS APIs. These hooks log and call the original implementation.

\`projectConfig.certRepinning\` is also disabled by default. When enabled, it loads the configured CA certificate from the target device and supplies its TrustManager to future Java \`SSLContext.init()\` calls. The app process must be able to read the configured path.

\`projectConfig.rootBypass\` and \`projectConfig.sslPinningBypass\` are disabled by default. Root bypass manages both Java and native checks. SSL bypass covers common Java libraries; keep its heuristic \`dynamicFallback\` off unless static hooks are insufficient. Use either SSL bypass or certificate re-pinning, not both.

\`projectConfig.iosSslPinningBypass\` and \`projectConfig.iosJailbreakBypass\` are also disabled by default. iOS modules remain idle when the ObjC runtime is unavailable; Android modules likewise remain idle without Java.

## Android Bridge Imports

When using kit helpers like \`withJava()\`, import \`Java\` from \`@nquangit/f-kit\` or \`@nquangit/f-kit/android\`. Avoid importing \`Java\` directly from \`frida-java-bridge\` in generated project modules, because that can create a second bridge instance whose class loader is not initialized.

For iOS helpers, import \`ObjC\` and \`withObjC()\` from \`@nquangit/f-kit\` or \`@nquangit/f-kit/ios\` so the agent uses the kit's single ObjC bridge instance.

## Library Link

The generated \`package.json\` links \`@nquangit/f-kit\` from:

\`\`\`text
${kitRoot}
\`\`\`

If the library source changes, rebuild it before rebuilding this project:

\`\`\`powershell
cd ${kitRoot}
npm run build:lib
cd -
npm run build:agent
\`\`\`

## Configure

Edit \`agent/config.ts\` for target-specific values. Passive analysis is enabled by default; detection hooks, bypass modules, certificate re-pinning, and Flutter Burp are disabled by default:

\`\`\`ts
passiveAnalysis: { enabled: true, includeAndroid: true, includeIos: true }
detectionHooks: { enabled: false, root: true, debugger: true, ssl: true }
rootBypass: { enabled: false, javaHooks: true, nativeHooks: true }
certRepinning: {
  enabled: false,
  certificatePath: "/data/local/tmp/cert-der.crt",
  delayMs: 0,
  certificateAlias: "ca"
}
sslPinningBypass: { enabled: false, dynamicFallback: false }
iosSslPinningBypass: { enabled: false }
iosJailbreakBypass: { enabled: false }
flutterBurp: {
  enabled: false,
  burpHost: "127.0.0.1",
  burpPort: 8080,
  targets: [{ host: "example.com", port: 443 }]
}
\`\`\`
`;
}

function sanitizePackageName(rawName) {
  const trimmed = rawName.trim();
  if (trimmed.startsWith("@") && trimmed.includes("/")) {
    const [scope, name] = trimmed.split("/", 2);
    return `${sanitizeSegment(scope, true)}/${sanitizeSegment(name, false)}`;
  }
  return sanitizeSegment(trimmed, false);
}

function sanitizeSegment(value, scoped) {
  const prefix = scoped ? "@" : "";
  const withoutScope = scoped ? value.replace(/^@/, "") : value;
  const sanitized = withoutScope
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  return `${prefix}${sanitized || "frida-agent"}`;
}

function toPosixPath(filePath) {
  return path.resolve(filePath).replace(/\\/g, "/");
}

function relativeToTarget(filePath) {
  return path.relative(targetDir, filePath).replace(/\\/g, "/");
}

function printSummary(projectDir, name, kitRoot, initOptions) {
  console.log("\nfrida-new-project");
  console.log("Credit: nquangit");
  console.log(`Initialized ${name}`);
  console.log(`Project: ${projectDir}`);
  console.log(`Mode: ${initOptions.mode}`);
  if (initOptions.link === "file") {
    console.log(`Linked ${kitPackage.name}: file:${toPosixPath(kitRoot)}`);
  } else if (initOptions.link === "registry") {
    console.log(`Using ${kitPackage.name}@^${kitPackage.version} from GitHub Packages (needs a read:packages token in ~/.npmrc)`);
  }

  printList("Created", created);
  printList("Updated", updated);
  printList("Kept", skipped);

  if (!initOptions.install) {
    console.log("\nNext commands:");
    console.log(`  cd ${projectDir}`);
    console.log("  npm install");
    console.log("  npm run typecheck");
    console.log("  npm run dev -- -U -f <package.name>");
  }
}

function printList(label, values) {
  if (values.length === 0) {
    return;
  }
  console.log(`\n${label}:`);
  for (const value of values) {
    console.log(`  ${value}`);
  }
}

function printHelp() {
  console.log(`frida-new-project\nCredit: nquangit\n\nUsage: frida-new-project [project-dir] [options]

Options:
  --name <name>       Package/project name. Defaults to target directory name.
  --mode <mode>       Project mode: simple, structured, or combined. Default: combined.
  --force             Overwrite generated files instead of keeping existing files.
  --install           Run npm install after files are generated.
  --no-install        Do not run npm install. This is the default.
  --link <mode>       Dependency link mode: file, registry (GitHub Packages) or none. Default: file.
  --kit-path <path>   Override path used for the @nquangit/f-kit file link.
  -h, --help          Show this help.

Examples:
  frida-new-project D:\\Work\\mobile-agent --name mobile-agent
  frida-new-project D:\\Work\\typed-agent --mode structured
  frida-new-project D:\\Work\\combined-agent --mode combined
  frida-new-project . --install
  frida-new-project D:\\Work\\agent --force --kit-path D:\\Me\\PEN\\Mobile\\frida_base
`);
}






