# f-kit

Reusable Frida 17+ TypeScript helpers for Android and iOS, with simple JavaScript, structured TypeScript, and combined project scaffolds.

This project is designed to become the shared library for future Frida projects. Build it once into `lib/`, install it into another Frida TypeScript project as `@nquangit/f-kit` (from source or from npm), then import only the helpers you need.

## Features

- **Android:** SSL-pinning bypass (trust-all `SSLContext`, OkHttp, Conscrypt, WebView, Cronet and more), CA re-pinning, root-detection bypass, JNI `RegisterNatives` monitor.
- **iOS:** SSL-pinning bypass (SecTrust, system BoringSSL, NSURLSession/WKWebView challenge delegates, AFNetworking, TrustKit), jailbreak-detection bypass (file probes, URL schemes, dyld image names, `fork`, `getenv`, sandbox-write probes), app info and Objective-C class/method listing.
- **Both:** Flutter traffic redirect to Burp, passive app analysis, file-I/O monitor, detection hooks, native module/export inspection, and a `$fk` REPL namespace with tab-completable native, Java and Objective-C trees.
- One agent bundle serves both platforms: Android modules idle without a Java VM, iOS modules idle without an Objective-C runtime.
- `frida-new-project` scaffolds new agents in simple JavaScript, structured TypeScript or combined mode.

## Quick Start

```powershell
npm install
npm run typecheck
npm run build:lib
npm run build:agent
npm run build:agent:debug
npm run smoke
```

Outputs:

- `lib/`: reusable package JS and `.d.ts` files.
- `dist/agent.js`: compressed current agent bundle.
- `dist/agent.debug.js`: debug bundle with source-map data.

Load the current agent:

```powershell
frida -U -f <package.name> -l dist/agent.js
# iOS:
frida -U -f <bundle.id> -l dist/agent.js
```

## Install From npm

```powershell
npm install --save-dev @nquangit/f-kit
```

No login is needed: the package is public on npmjs.com and published with provenance. Or generate a project that already depends on it:

```powershell
node .\bin\frida-new-project.mjs D:\Work\new-agent --link registry
```

GitHub Packages carries the same versions (`https://npm.pkg.github.com`). Its npm registry needs a token even for public packages, so use it only when you specifically want it: put a classic personal access token with `read:packages` in your user-level `~/.npmrc` as `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}`, and map the scope in the project with `@nquangit:registry=https://npm.pkg.github.com`.

Releases are published by `.github/workflows/publish.yml` to both registries when a `v*` tag matching `package.json` is pushed. See [Publishing](docs/PUBLISHING.md).

## Documentation

- [Wiki](https://github.com/nquangit/f-kit/wiki) (source in [docs/wiki](docs/wiki/Home.md)): task-oriented guides (install, Android and iOS quick starts, REPL, modules, releasing, troubleshooting).
- [Publishing](docs/PUBLISHING.md): release a new version to npmjs.com and GitHub Packages, and consume it.
- [Implementation Guide](docs/IMPLEMENTATION_GUIDE.md): build this project, store/use `lib/`, and import it in another Frida TypeScript project.
- [API Reference](docs/API_REFERENCE.md): every public helper, type, and current agent module.
- [Extending Guide](docs/EXTENDING.md): how to add future core, Android, iOS, Flutter, native, and agent functions cleanly.
- [Project Initializer](docs/PROJECT_INITIALIZER.md): scaffold a new Frida TypeScript project from this kit.

## Initialize A New Project

Run directly from this repository:

```powershell
node .\bin\frida-new-project.mjs D:\Work\new-frida-agent --name new-frida-agent
```

The initializer defaults to combined mode: the full structured TypeScript scaffold plus one `agent/scratch.js` file for quick JavaScript experiments.

Use simple JavaScript mode explicitly when you want only `agent/main.js`. Its build wrapper injects `Java`, `ObjC`, and a `FridaKit` facade:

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
  iosSslPinningBypass: { enabled: false },
  iosJailbreakBypass: { enabled: false },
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
$fk.help()
$fk.native.modules("app")
$fk.ios.info()
$fk.objc.NSFileManager.fileExistsAtPath_.trace()
$fk.help("file")
```

The short `$fk` namespace avoids generic global names and does not overwrite an existing property.

Or register the command globally for local development:

```powershell
npm link
frida-new-project D:\Work\new-frida-agent --install
```

## Import Examples

```ts
import {
  Java,
  ObjC,
  createAndroidCertRepinningModule,
  createAndroidRootBypassModule,
  createAndroidSslPinningBypassModule,
  createLogger,
  runAgent,
  type AgentModule
} from "@nquangit/f-kit";
import { withJava } from "@nquangit/f-kit/android";
import { hookObjCMethod, withObjC } from "@nquangit/f-kit/ios";
import { createFlutterBurpModule, startFlutterBurp } from "@nquangit/f-kit/flutter";
import { attachExport } from "@nquangit/f-kit/native";
import { createPassiveAnalysisModule } from "@nquangit/f-kit/analyze";
```

## Notes

- Library internals remain strict TypeScript. Simple projects support old JavaScript-style Frida scripts through the generated compatibility wrapper.
- Android bridge usage is explicit, but consumer projects should import `Java` from `@nquangit/f-kit` or `@nquangit/f-kit/android` when using kit helpers, so `withJava()` and `Java.use()` share one bridge instance.
- iOS helpers live under `src/ios/`. Consumer projects should import `ObjC` from `@nquangit/f-kit` or `@nquangit/f-kit/ios`, so direct Objective-C access and kit hooks share one bridge instance.
- Logging is console-only by default: headers stay colored for quick scanning, while structured metadata prints as dim readable key/value blocks.
- `frida-new-project` enables app-only passive native-module analysis by default and generates disabled file-I/O monitoring, observe-only detection hooks, root bypass, CA re-pinning, broad Java SSL-pinning bypass, iOS SSL-pinning and jailbreak bypasses, and Flutter/Burp components.
- Passive analysis uses a delayed, spawn-safe default profile with Android package and iOS bundle inspection; deep native and Java-wide scans are opt-in.
- Native inspection, Objective-C browsing, file-I/O tracing, and JNI helpers are available from `$fk` in Frida's REPL; hook/monitor helpers never install anything unless called.
- `certRepinning` and `sslPinningBypass` are alternative TLS strategies. Enable one, not both.
- Keep host `frida`/`frida-tools`, target `frida-server` or Gadget, and the bundled Frida package versions aligned (`npm run doctor`).
- iOS modules are verified by typecheck, builds and the host smoke test (which has no Objective-C runtime); they have not yet been run on a physical iOS device. See the known limitations in the [API Reference](docs/API_REFERENCE.md).
