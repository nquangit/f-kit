# Modules

Every feature is an `AgentModule` returned by a `create*Module(config)` factory and passed to `runAgent(config, modules)`. A module that throws during setup is logged and the others still load. Teardowns run in reverse order on `context.stop()` / RPC `unload()`.

Two kinds of defaults apply:

- **Factory default**: what `enabled` is when you call the factory without it (column "On by default").
- **Simple facade / generated config**: `FridaKit.start()` keeps every component except logging off when omitted, and `frida-new-project` writes every bypass/monitor with `enabled: false` (passive analysis `true`).

## Overview

| Module (factory) | Platform | On by default | `FridaKit.start` key | Name in logs |
|------------------|----------|---------------|----------------------|--------------|
| `createAndroidSslPinningBypassModule` | Android | yes | `sslPinningBypass` | `android-ssl-pinning-bypass` |
| `createAndroidCertRepinningModule` | Android | yes | `certRepinning` | `android-cert-repinning` |
| `createAndroidRootBypassModule` | Android | yes | `rootBypass` | `android-root-bypass` |
| `createIosSslPinningBypassModule` | iOS | yes | `iosSslPinningBypass` | `ios-ssl-pinning-bypass` |
| `createIosJailbreakBypassModule` | iOS | yes | `iosJailbreakBypass` | `ios-jailbreak-bypass` |
| `createFlutterBurpModule` | Android, iOS | yes | `flutterBurp` | `flutter-burp` |
| `createPassiveAnalysisModule` | both | yes | `analyzer` | `passive-analysis` |
| `createDetectionHooksModule` | Android (Java) | no | `detectionHooks` | `detection-hooks` |
| `createFileIoMonitorModule` | Android (Java + native) | no | `fileIo` | `file-io-monitor` |
| `monitorJniRegistrations` (helper, not a module) | Android | started on call | n/a (`$fk.jni.watch()`) | `android.jni` |

`sslPinningBypass` and `certRepinning` both own `SSLContext.init`. Enable one; enabling both in `FridaKit.start` logs a warning.

## Android SSL-pinning bypass

Trust-all `SSLContext` plus hooks for OkHttp, TrustKit, Conscrypt, legacy HTTP clients, WebView, Cordova, Cronet and common Flutter pinning plugins. All owned Java implementations are restored on stop.

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `delayMs` | `0` | |
| `trustAllSslContext` | `true` | |
| `libraryHooks` | `true` | |
| `webViewHooks` | `true` | |
| `dynamicFallback` | `false` | Hooks methods found in an `SSLPeerUnverifiedException` stack and guesses a return value. Heuristic; can change unrelated behavior |

## Android CA re-pinning

Loads a CA from the device, builds a KeyStore-backed TrustManager and swaps it into later `SSLContext.init()` calls. Covers Java TLS clients only, not native/Flutter TLS.

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `certificatePath` | required | Device path readable by the app, e.g. `/data/local/tmp/cert-der.crt` |
| `delayMs` | `0` | |
| `certificateAlias` | `"ca"` | |

## Android root bypass

Hides root packages, binaries, build tags and properties; rewrites root-related `Runtime.exec`, `ProcessBuilder` and libc `system`; hides matching paths from libc `fopen`. `Build.TAGS` `test-keys` → `release-keys`.

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `delayMs` | `0` | |
| `javaHooks` | `true` | |
| `hotJavaHooks` | `false` | Process-wide `String.contains` / `BufferedReader.readLine` hooks; expensive |
| `nativeHooks` | `true` | |
| `packages` | built-in list | Replaces the built-in list |
| `binaries` | built-in list | Replaces the built-in list |
| `properties` | built-in safe values | Extends/overrides the built-in values |
| `replacementPackage` | `"org.cinna.frida.missing"` | |
| `replacementCommand` | `"grep"` | Used for exact probes (`sh`, `id`, `mount`, `getprop`, ...); commands running a root binary point at a missing executable |

## iOS SSL-pinning bypass

Four independent hook groups. Details in [iOS Internals](iOS-Internals.md#ssl-pinning-bypass).

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `delayMs` | `0` | |
| `secTrustHooks` | `true` | `SecTrustEvaluateWithError`, `SecTrustEvaluate`, `SecTrustGetTrustResult` |
| `boringSslHooks` | `true` | System `libboringssl.dylib`: `SSL_VERIFY_NONE` + PSK identity |
| `delegateHooks` | `true` | `NSURLSession` / `WKWebView` server-trust challenges in app classes |
| `libraryHooks` | `true` | AFNetworking `AFSecurityPolicy`, TrustKit `TSKPinningValidator` |
| `appPaths` | app bundle | Extra module path prefixes for finding delegate classes |

## iOS jailbreak bypass

Details in [iOS Internals](iOS-Internals.md#jailbreak-bypass).

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `delayMs` | `0` | |
| `nativeHooks` | `true` | `access`, `stat`, `lstat`, `fopen`, `opendir`, `getenv` |
| `hotNativeHooks` | `false` | Also `open()`; runs on every file access |
| `forkHook` | `true` | `fork()` returns -1 |
| `dyldHooks` | `true` | Renames matching images from `_dyld_get_image_name` |
| `objcHooks` | `true` | `NSFileManager` existence checks, `UIApplication canOpenURL:`, `NSString` writes outside the sandbox |
| `paths` | `defaultIosJailbreakPaths` | Replaces the list; a path also hides everything below it |
| `urlSchemes` | `defaultIosJailbreakUrlSchemes` | Replaces the list (no `://`) |
| `imagePatterns` | `defaultIosJailbreakImagePatterns` | Replaces the list (case-insensitive substrings) |
| `environmentVariables` | `defaultIosJailbreakEnvironmentVariables` | Replaces the list |

## Flutter Burp

Tracks `getaddrinfo()` for the target hosts and rewrites matching IPv4 `connect()` calls to the Burp listener. Android (`libc.so`) and iOS (global exports, BSD `sockaddr`). Does not disable Flutter's TLS verification.

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `burpHost` | required | IPv4 address reachable from the device |
| `burpPort` | required | |
| `targets` | required | `[{ host, port? }]`; with `port`, both resolved IP and original port must match |

## Passive analysis

Logs process/runtime info, Android package and iOS bundle metadata, loaded native modules, thread entrypoints and heuristic signals (frameworks, jailbreak and instrumentation names). Observe-only; deep scans are opt-in. Results are in state (`analysisNativeModules`, `analysisIosApp`, ...).

| Key | Default | Notes |
|-----|---------|-------|
| `enabled` | `true` | |
| `delayMs` | `500` | Keeps spawn from being held up |
| `includeProcess`, `includeAndroid`, `includeIos`, `includeNativeModules`, `includeThreads`, `includeSignals` | `true` | |
| `nativeModuleScope` | `"app"` | `"all"` includes system/APEX/vendor libraries |
| `appPackageName`, `appNativePaths` | none | Refine app ownership |
| `maxLogItems` | `40` | Console cap; full results stay in state |
| `maxNativeSignals`, `maxJavaClassSignals`, `maxJavaMethodSignals` | `80` | |
| `scanNativeExports`, `scanNativeImports`, `scanNativeSymbols`, `scanJavaClasses`, `scanJavaMethods` | `false` | Expensive; enable one at a time. Symbols are the most expensive |

## Detection hooks

Observe-only: logs root-ish file/process checks, debugger checks and common SSL/TLS API calls, always calling the original.

| Key | Default |
|-----|---------|
| `enabled` | `false` |
| `root` | `true` |
| `debugger` | `true` |
| `ssl` | `true` |

## File-I/O monitor

Observe-only. Java: `FileInputStream`, `FileOutputStream`. Native: `open`/`openat`, `read`, `write`, `close`. Events and counters in `state.values.fileIoMonitor`. Detaches itself when `maxEvents` is reached.

| Key | Default |
|-----|---------|
| `enabled` | `false` |
| `java`, `native` | `true` |
| `captureData` | `false` |
| `maxCaptureBytes` | `64` |
| `includeBacktrace` | `false` |
| `includePaths` | `[]` |
| `excludePaths` | `["/proc/self/fd/"]` |
| `includeUnknownPaths` | `false` |
| `maxEvents` | `1000` |
| `maxStoredEvents` | `100` |
| `logEvents` | `true` |

## JNI registration monitor

`monitorJniRegistrations(options?)` hooks ART's `RegisterNatives` and logs dynamically registered methods with module/offset. Returns `{ getRegistrations(), detach() }`. Never enabled automatically; start it early (`$fk.jni.watch()` at the prompt).

| Option | Default |
|--------|---------|
| `moduleName` | `"libart.so"` |
| `maxRegistrations` | `2000` |
| `includeBacktrace` | `false` |
| `onRegistration` | none |
| `logger` | `android.jni` logger |

## Sample-agent module

`agent/modules/bypass-ssl.ts` (`createBypassSslModule`) is target-specific and not exported: it combines Flutter Burp with a hook on a configured Java "security detector" method. Its values live in `agent/config.ts` (`bypassSslConfig`) and can be overridden with `frida -P`.
