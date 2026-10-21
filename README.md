# Cinna Frida Kit

Reusable Frida 17+ TypeScript helpers with simple JavaScript, structured TypeScript, and combined project scaffolds.

This project is designed to become the shared library for future Frida projects. Build it once into `lib/`, install it into another Frida TypeScript project as `@cinna/frida-kit`, then import only the helpers you need.

## Quick Start

```powershell
npm install
npm run typecheck
npm run build:lib
npm run build:agent
npm run build:agent:debug
```

Outputs:

- `lib/`: reusable package JS and `.d.ts` files.
- `dist/agent.js`: compressed current agent bundle.
- `dist/agent.debug.js`: debug bundle with source-map data.

Load the current agent:

```powershell
frida -U -f <package.name> -l dist/agent.js
```

## Documentation

- [Implementation Guide](docs/IMPLEMENTATION_GUIDE.md): build this project, store/use `lib/`, and import it in another Frida TypeScript project.
- [API Reference](docs/API_REFERENCE.md): every public helper, type, and current agent module.
- [Extending Guide](docs/EXTENDING.md): how to add future core, Android, Flutter, native, and agent functions cleanly.
- [Project Initializer](docs/PROJECT_INITIALIZER.md): scaffold a new Frida TypeScript project from this kit.

## Initialize A New Project

Run directly from this repository:

```powershell
node .\bin\frida-new-project.mjs D:\Work\new-frida-agent --name new-frida-agent
```

The initializer defaults to combined mode: the full structured TypeScript scaffold plus one `agent/scratch.js` file for quick JavaScript experiments.

Use simple JavaScript mode explicitly when you want only `agent/main.js`. Its build wrapper injects `Java` and a `FridaKit` facade:

```powershell
node .\bin\frida-new-project.mjs D:\Work\simple-agent --mode simple
```

```js
const agent = FridaKit.start({
  name: "my-agent",
  logging: { enabled: true, level: "debug" },
  analyzer: { enabled: true },
  detectionHooks: { enabled: false },
  rootBypass: { enabled: false },
  certRepinning: {
    enabled: false,
    certificatePath: "/data/local/tmp/cert-der.crt"
  },
  sslPinningBypass: {
    enabled: false,
    dynamicFallback: false
  },
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [{ host: "example.com", port: 443 }]
  }
});

const log = agent.createLogger("main");
```

Use the module-oriented TypeScript scaffold when needed:

```powershell
node .\bin\frida-new-project.mjs D:\Work\typed-agent --mode structured
```

You can also select combined explicitly:

```powershell
node .\bin\frida-new-project.mjs D:\Work\combined-agent --mode combined
```

Every generated mode includes a development command. Everything after `--` is passed directly to Frida:

```powershell
npm run dev -- -U -f <package.name> --runtime=v8
```

Structured and combined mode use Frida 17's direct TypeScript compiler/watch support. Simple mode automatically watches and rebuilds its compatibility bundle.

After any generated agent loads, use the helpers directly from Frida's prompt:

```js
$fridaKit.help()
$fridaKit.native.modules("app")
$fridaKit.help("file")
```

The single `$fridaKit` namespace avoids generic global names and does not overwrite an existing property.

Or register the command globally for local development:

```powershell
npm link
frida-new-project D:\Work\new-frida-agent --install
```

## Import Examples

```ts
import {
  Java,
  createAndroidCertRepinningModule,
  createAndroidRootBypassModule,
  createAndroidSslPinningBypassModule,
  createLogger,
  runAgent,
  type AgentModule
} from "@cinna/frida-kit";
import { withJava } from "@cinna/frida-kit/android";
import { createFlutterBurpModule, startFlutterBurp } from "@cinna/frida-kit/flutter";
import { attachExport } from "@cinna/frida-kit/native";
import { createPassiveAnalysisModule } from "@cinna/frida-kit/analyze";
```

## Notes

- Library internals remain strict TypeScript. Simple projects support old JavaScript-style Frida scripts through the generated compatibility wrapper.
- Android bridge usage is explicit, but consumer projects should import `Java` from `@cinna/frida-kit` or `@cinna/frida-kit/android` when using kit helpers, so `withJava()` and `Java.use()` share one bridge instance.
- Logging is console-only by default: headers stay colored for quick scanning, while structured metadata prints as dim readable key/value blocks.
- `frida-new-project` enables app-only passive native-module analysis by default and generates disabled file-I/O monitoring, observe-only detection hooks, root bypass, CA re-pinning, broad Java SSL-pinning bypass, and Flutter/Burp components.
- Passive analysis uses a delayed, spawn-safe default profile; deep native and Java-wide scans are opt-in.
- Native inspection, file-I/O tracing, and JNI helpers are available from `$fridaKit` in Frida's REPL; hook/monitor helpers never install anything unless called.
- `certRepinning` and `sslPinningBypass` are alternative TLS strategies. Enable one, not both.
- Keep host `frida`/`frida-tools`, target `frida-server` or Gadget, and the bundled Frida package versions aligned.






