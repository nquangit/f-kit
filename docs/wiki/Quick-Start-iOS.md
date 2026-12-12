# Quick Start: iOS

> The iOS modules pass host-side typecheck, builds and the smoke test, but have not yet been run on a physical iOS device. Report what you see. See [iOS Internals](iOS-Internals.md#known-limitations).

## 1. Build and load

```powershell
npm run build:agent
frida-ps -Uai                                   # find the bundle ID
frida -U -f <bundle.id> -l dist/agent.js
```

Spawn (`-f`) is strongly recommended on iOS: the BoringSSL hooks only cover SSL contexts created after they are installed, and they are skipped if `libboringssl.dylib` is not loaded yet when setup runs. Delegate challenge hooks also scan app classes only once, at setup.

In a generated project:

```powershell
npm run dev -- -U -f <bundle.id>
```

## 2. Enable bypass modules

### Simple mode

```js
const agent = FridaKit.start({
  name: "ios-agent",
  logging: { enabled: true, level: "debug" },
  analyzer: { enabled: true, includeIos: true },
  iosSslPinningBypass: { enabled: true },
  iosJailbreakBypass: { enabled: true, hotNativeHooks: false }
});
```

### Structured / combined mode (`agent/config.ts`)

Generated projects keep both iOS modules disabled; switch them on:

```ts
iosSslPinningBypass: {
  enabled: true,
  delayMs: 0,
  secTrustHooks: true,
  boringSslHooks: true,
  delegateHooks: true,
  libraryHooks: true
},
iosJailbreakBypass: {
  enabled: true,
  delayMs: 0,
  nativeHooks: true,
  hotNativeHooks: false,
  forkHook: true,
  dyldHooks: true,
  objcHooks: true
},
```

### By hand

```ts
import {
  createIosJailbreakBypassModule,
  createIosSslPinningBypassModule,
  installReplApi,
  runAgent
} from "@nquangit/f-kit";

const context = runAgent({ name: "ios-agent" }, [
  createIosJailbreakBypassModule(),   // enabled by default when constructed directly
  createIosSslPinningBypassModule()
]);
installReplApi(context);
```

Flutter apps on iOS: `flutterBurp` redirects IPv4 `connect()` to Burp, but does not defeat Flutter's own TLS checks (Flutter's BoringSSL is statically linked into `Flutter.framework`).

Options for both modules are in [Modules](Modules.md); how they work is in [iOS Internals](iOS-Internals.md).

## 3. First steps in the REPL

```js
$fk.help("ios")
$fk.ios.info()                                   // bundle id, version, paths, OS version
$fk.ios.classes(/session/i)                      // app-owned classes by default
$fk.ios.methods("NSURLSession", /task/i, true)   // include inherited
$fk.ios.instances("NSURLSession", 5)
$fk.objc.NSFileManager.fileExistsAtPath_.trace()
$fk.ios.trace("NSURLSession", /^- dataTask/, { maxPerSecond: 20 })
$fk.native.modules("app")
$fk.unhookAll()
```

Selector mapping in `$fk.objc`: `- foo:bar:` becomes `foo_bar_`, `+ foo` becomes `$foo`; `$fk.objc.<Class>.$class` is `ObjC.classes.<Class>`.

Quick commands:

```text
.classes NSURL
.otrace NSFileManager -fileExistsAtPath:
.unhook
```

More in [REPL](REPL.md).
