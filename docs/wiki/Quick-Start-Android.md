# Quick Start: Android

## 1. Build and load

```powershell
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
```

Spawn (`-f`) is recommended: hooks are in place before the app's own startup checks run. Attaching to a running app (`-n <process>` or `-p <pid>`) works for the REPL, but early TLS, root and JNI checks will already have happened.

In a generated project, use the dev runner. Everything after `--` goes straight to Frida:

```powershell
npm run dev -- -U -f <package.name>
npm run dev -- -U -f <package.name> --runtime=v8
```

## 2. Enable bypass modules

### Simple mode (`FridaKit.start`)

In `agent/main.js` (simple mode) the build wrapper injects `Java`, `ObjC` and `FridaKit`:

```js
const agent = FridaKit.start({
  name: "my-agent",
  logging: { enabled: true, level: "debug" },
  analyzer: { enabled: true },
  rootBypass: { enabled: true },
  sslPinningBypass: { enabled: true, dynamicFallback: false },
  // Alternative TLS strategy; do not enable together with sslPinningBypass:
  certRepinning: false,
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [{ host: "api.example.com", port: 443 }]
  }
});

const log = agent.createLogger("main");
```

`logging`, `analyzer`, `detectionHooks` and `fileIo` accept a boolean or an options object. The bypass keys accept `false` or a module config; a supplied config is enabled unless it says `enabled: false`. Omitted components stay off (logging stays on).

### Structured / combined mode (`agent/config.ts`)

Generated projects wire every module in `agent/index.ts`; you only flip flags in `agent/config.ts`:

```ts
export const projectConfig: ProjectConfig = {
  // ...
  rootBypass: { enabled: true, delayMs: 0, javaHooks: true, hotJavaHooks: false, nativeHooks: true },
  sslPinningBypass: {
    enabled: true,
    delayMs: 0,
    trustAllSslContext: true,
    libraryHooks: true,
    webViewHooks: true,
    dynamicFallback: false
  },
  certRepinning: { enabled: false, certificatePath: "/data/local/tmp/cert-der.crt", delayMs: 0, certificateAlias: "ca" },
  // ...
};
```

Composing modules by hand:

```ts
import {
  createAndroidRootBypassModule,
  createAndroidSslPinningBypassModule,
  installReplApi,
  runAgent
} from "@nquangit/f-kit";

const context = runAgent({ name: "my-agent", logLevel: "debug" }, [
  createAndroidRootBypassModule({ enabled: true }),
  createAndroidSslPinningBypassModule({ enabled: true })
]);
installReplApi(context);
```

`sslPinningBypass` and `certRepinning` both replace `SSLContext.init`. Pick one. For CA re-pinning, push your proxy CA (DER) to a path the app can read, for example `/data/local/tmp/cert-der.crt`.

See [Modules](Modules.md) for every option.

### Runtime parameters

Target values can be passed at load time instead of being committed. The sample agent reads `bypassSsl` this way (`waitForParameters: true` in `agent/config.ts`):

```powershell
frida -U -f com.app -l dist/agent.js -P '{"bypassSsl":{"flutterBurp":{"burpHost":"10.0.0.2","burpPort":8080,"targets":[{"host":"api.app.com","port":443}]}}}'
```

Objects are deep-merged, arrays replaced, unknown keys and wrong types are ignored with a warning. See `examples/agent-parameters.ts`.

## 3. First steps in the REPL

```js
$fk.help()
$fk.native.modules("app")                 // app-owned native libraries
$fk.state("analysisNativeModules")        // passive-analysis snapshot
$fk.mods.libc_so.open.trace(2)            // trace an export
$fk.classes.java.io.File.exists.trace()   // trace every overload
$fk.java.instances("com.example.Target", 5)
$fk.jni.watch()                           // RegisterNatives monitor (start early)
$fk.unhookAll()
```

Quick commands:

```text
.mods app
.exports libtarget.so encrypt
.trace libc.so open 2
.classes com.example
.jtrace java.io.File exists
.unhook
```

More in [REPL](REPL.md).
