# API Reference

This reference covers the package exports and the current agent-local module.

## Entry Points

- `@cinna/frida-kit`: exports core, Android, Flutter, and native helpers.
- `@cinna/frida-kit/core`: exports only core helpers.
- `@cinna/frida-kit/android`: exports Android Java helpers.
- `@cinna/frida-kit/flutter`: exports Flutter helpers.
- `@cinna/frida-kit/native`: exports native module, memory, and hook helpers.
- `@cinna/frida-kit/analyze`: exports passive analysis and observe-only detection hook modules.

## Core: Agent Runner

### Simple JavaScript Facade

`createSimpleApi()` creates the facade injected as the lexical `FridaKit` identifier by simple-project build wrappers. `startSimpleAgent(options?)` starts the same facade directly from a module. The wrapper deliberately does not overwrite Frida CLI's potentially read-only global `Java` property.

```js
const agent = FridaKit.start({
  name: "target-agent",
  logging: { enabled: true, level: "debug" },
  analyzer: { enabled: true, includeAndroid: true },
  detectionHooks: { enabled: false, root: true, debugger: true, ssl: true },
  rootBypass: { enabled: false, javaHooks: true, nativeHooks: true },
  certRepinning: {
    enabled: false,
    certificatePath: "/data/local/tmp/cert-der.crt"
  },
  sslPinningBypass: {
    enabled: false,
    trustAllSslContext: true,
    libraryHooks: true,
    webViewHooks: true,
    dynamicFallback: false
  },
  flutterBurp: {
    enabled: false,
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [{ host: "example.com", port: 443 }]
  }
});

const log = agent.createLogger("hook");
```

`logging`, `analyzer`, and `detectionHooks` accept either a boolean or an options object. Logging defaults to enabled; analysis and detection hooks default to disabled when omitted. `rootBypass`, `certRepinning`, `sslPinningBypass`, and `flutterBurp` accept `false` or their module config. They are disabled when omitted; a supplied config is enabled unless it contains `enabled: false`.

`SimpleApi` exposes:

- `Java`: the kit's shared `frida-java-bridge` instance
- `start(options?)`: start one simple agent
- `createLogger(namespace)`: create a logger before or after startup
- `getState()`: return current state or `null`
- `stop()`: execute registered teardowns and return state, or `null`
- `isStarted()`: report whether the facade has an active agent

`SimpleAgent` exposes its `context`, root `logger`, `createLogger(namespace)`, `getState()`, and idempotent `stop()` methods. Passive analysis is a one-time collection operation. Java detection hooks are observe-only and restore the implementations they still own when stopped.

### `runAgent(config?: AgentConfig, modules?: AgentModule[]): AgentContext`

Initializes logger config, creates shared state, registers default RPC exports, runs enabled modules, and returns the agent context.

Default RPC exports:

- `ping()`
- `getState()`
- `setLogLevel(level)`
- `unload()`

### `AgentConfig`

```ts
interface AgentConfig {
  name?: string;
  logLevel?: LogLevelName;
  mirrorLogsToHost?: boolean;
  runtime?: Record<string, unknown>;
}
```

`mirrorLogsToHost` mirrors structured log events through `send()`. Keep it `false` for console-only logging.

### `AgentModule`

```ts
interface AgentModule {
  name: string;
  enabled?: boolean;
  setup(context: AgentContext): void | AgentTeardown;
}
```

Return a teardown function when the module installs hooks/listeners that should be detached by RPC `unload()`.

### `AgentContext`

```ts
interface AgentContext {
  config: Required<AgentConfig>;
  logger: Logger;
  state: RpcState;
  addTeardown(teardown: AgentTeardown): void;
  getState(): JsonValue;
  setState(key: string, value: unknown): void;
  stop(): JsonValue;
}
```

Use `context.logger` inside modules so each module gets a namespace like `<agent-name>:<module-name>`.
`stop()` runs registered teardowns once, records `stopped: true` in state, and returns serialized state. The RPC `unload()` export calls the same method.

### `AgentTeardown`

```ts
type AgentTeardown = () => void;
```

## Core: Config

### `defaultAgentConfig`

Default resolved agent settings:

- `name`: `cinna-frida-kit`
- `logLevel`: `info`
- `mirrorLogsToHost`: `false`
- `runtime`: `{}`

### `resolveAgentConfig(config?: AgentConfig): Required<AgentConfig>`

Merges caller config with defaults and merges nested `runtime` values.

### `getRuntimeInfo(): RuntimeInfo`

Returns Frida runtime info:

```ts
interface RuntimeInfo {
  arch: string;
  platform: string;
  pointerSize: number;
  codeSigningPolicy: string;
  pageSize: number;
}
```

## Core: Logger

### `LogLevel`

Enum values:

- `LogLevel.Trace`
- `LogLevel.Debug`
- `LogLevel.Info`
- `LogLevel.Warn`
- `LogLevel.Error`

### `LogLevelName`

String union: `"trace" | "debug" | "info" | "warn" | "error"`.

### `LogMetadataFormat`

String union: `"pretty" | "json"`. `"pretty"` renders nested key/value detail blocks and small tables for arrays of flat objects. `"json"` renders the original compact JSON metadata array.

### `configureLogger(options: LoggerOptions): Required<LoggerOptions>`

Updates global logger options and returns the resolved options.

```ts
configureLogger({
  level: "debug",
  includeTimestamp: true,
  includeConsole: true,
  color: true,
  metadataFormat: "pretty",
  mirrorToHost: false
});
```

### `getLoggerOptions(): Required<LoggerOptions>`

Returns a copy of the current logger options.

### `createLogger(namespace: string): Logger`

Creates a namespace logger with methods:

- `trace(message, ...metadata)`
- `debug(message, ...metadata)`
- `info(message, ...metadata)`
- `warn(message, ...metadata)`
- `error(message, ...metadata)`

Console output uses ANSI colors for the timestamp, level, namespace, and message. Metadata defaults to a readable indented block rendered dim so it stays easy to scan. Set `metadataFormat: "json"` to restore compact JSON metadata output, or set `color: false` for fully plain text.

### `LoggerOptions`

```ts
interface LoggerOptions {
  level?: LogLevelName;
  mirrorToHost?: boolean;
  includeTimestamp?: boolean;
  includeConsole?: boolean;
  color?: boolean;
  metadataFormat?: LogMetadataFormat;
}
```

### `LogEvent`

Structured event shape used when `mirrorToHost` is enabled:

```ts
interface LogEvent {
  type: "log";
  timestamp: string | null;
  namespace: string;
  level: LogLevelName;
  message: string;
  metadata: JsonValue[];
}
```

## Core: Colors

### `colorize(text, color, enabled?, styles?): string`

Applies an ANSI 8-color foreground and optional styles.

```ts
colorize("ok", "green", true, ["bold"]);
```

### `colorize256(text, color, enabled?, styles?): string`

Applies an ANSI 256-color foreground.

```ts
colorize256("namespace", { code: 117 }, true, ["bold"]);
```

### `styleText(text, styles, enabled?): string`

Applies styles without changing foreground color.

```ts
styleText("metadata", ["dim"], true);
```

### `ansiReset`

ANSI reset sequence.

### `AnsiColor`, `Ansi256Color`, `AnsiStyle`

Types used by the color helpers.

## Core: RPC

### `createRpcState(name, values?): RpcState`

Creates state with `name`, `startedAt`, and caller values.

### `registerRpcExports(extraExports?, state?): RpcExportMap`

Sets `rpc.exports` to default exports plus caller exports. Caller exports override default exports with the same name.

Default exports:

- `ping()`
- `getState()`
- `setLogLevel(level)`

### `RpcHandler`

```ts
type RpcHandler = (...args: unknown[]) => unknown;
```

### `RpcExportMap`

```ts
type RpcExportMap = Record<string, RpcHandler>;
```

### `RpcState`

```ts
interface RpcState {
  name: string;
  startedAt: string;
  values: Record<string, unknown>;
}
```

## Core: Serialization

### `serializeValue(value, depth?): JsonValue`

Safely converts values into JSON-compatible data. Handles primitives, arrays, objects, `Error`, `NativePointer`-like values, `ArrayBuffer`, typed arrays, functions, and deep objects.

### `serializeError(error): JsonValue`

Alias helper for serializing thrown values and `Error` objects.

### `JsonPrimitive`, `JsonValue`

JSON-compatible type aliases used by logs and RPC state.

## Core: Guards

### `safeCall(label, action, logger?): T | null`

Runs an action and returns `null` on error. Logs the serialized error when a logger is provided.

### `requireValue(value, message): T`

Returns the value if present, otherwise throws `Error(message)`.

### `isFridaRuntimeAvailable(): boolean`

Checks whether Frida globals like `Process`, `Interceptor`, and `Module` exist.

## Analyze

### `createPassiveAnalysisModule(config?): AgentModule`

Creates a passive module that logs app/runtime analysis without changing behavior. Default generated projects enable it after a short startup delay so spawn is not held up by analysis.

The safe default profile includes process/runtime details, Android package metadata when Java is available, loaded native modules, thread entrypoints, and heuristic signals from native module names. Export, import, symbol, Java-class, and Java-method enumeration are opt-in because these wider scans can be expensive or unstable in some Android processes.

### `createDetectionHooksModule(config?): AgentModule`

Creates a disabled-by-default observe-only hook module. When enabled, it logs root-ish file/process checks, debugger checks, and common SSL/TLS API calls while always calling the original implementation.

### `PassiveAnalysisConfig`

```ts
interface PassiveAnalysisConfig {
  enabled?: boolean;
  delayMs?: number;
  includeProcess?: boolean;
  includeAndroid?: boolean;
  includeNativeModules?: boolean;
  includeThreads?: boolean;
  includeSignals?: boolean;
  maxLogItems?: number;
  maxNativeSignals?: number;
  maxJavaClassSignals?: number;
  maxJavaMethodSignals?: number;
  scanNativeExports?: boolean;
  scanNativeImports?: boolean;
  scanNativeSymbols?: boolean;
  scanJavaClasses?: boolean;
  scanJavaMethods?: boolean;
}
```

The default `delayMs` is `500`. Native deep-scan flags and both Java-wide scan flags default to `false`. Console collection output is capped by `maxLogItems` (default `40`), while complete results remain available in agent state. Enable one scan source at a time when investigating a target, starting with Java classes, native exports, or native imports. Symbol enumeration is normally the most expensive option.

### `DetectionHooksConfig`

```ts
interface DetectionHooksConfig {
  enabled?: boolean;
  root?: boolean;
  debugger?: boolean;
  ssl?: boolean;
}
```

Signal records are heuristic indicators, not proof that a control is active.

## Android

### `Java`

Named export of the `frida-java-bridge` instance used by the kit's Android helpers. Consumer projects should import this value when using `withJava()` so `Java.perform()` and `Java.use()` share the same bridge instance.

```ts
import { Java, withJava } from "@cinna/frida-kit/android";
```

### `createAndroidCertRepinningModule(config): AgentModule`

Loads a CA certificate from the target device, creates a KeyStore-backed TrustManager, and replaces the TrustManager passed to future `javax.net.ssl.SSLContext.init()` calls. The generated project config keeps it disabled by default.

```ts
createAndroidCertRepinningModule({
  enabled: true,
  certificatePath: "/data/local/tmp/cert-der.crt",
  delayMs: 0,
  certificateAlias: "ca"
});
```

`certificatePath` is a target-device path and must be readable by the application process. This module affects Java TLS clients that initialize an `SSLContext` after the hook is installed; it does not cover native/Flutter TLS stacks or every library-specific pinning implementation. `agent.stop()` clears pending setup and restores the owned `SSLContext.init` implementation.

### `AndroidCertRepinningConfig`

```ts
interface AndroidCertRepinningConfig {
  enabled?: boolean;
  certificatePath: string;
  delayMs?: number;
  certificateAlias?: string;
}
```

### `createAndroidSslPinningBypassModule(config): AgentModule`

Installs a trust-all `SSLContext` hook and optional hooks for OkHttp, TrustKit, Conscrypt, legacy HTTP clients, WebView, Cordova, Cronet, and common Flutter pinning plugins. All owned Java implementations are restored by `agent.stop()`.

```ts
createAndroidSslPinningBypassModule({
  enabled: true,
  trustAllSslContext: true,
  libraryHooks: true,
  webViewHooks: true,
  dynamicFallback: false
});
```

`dynamicFallback` hooks methods discovered from an `SSLPeerUnverifiedException` stack and guesses a successful return value. It is intentionally disabled by default because this heuristic can change unrelated behavior or return an invalid value. Do not enable this module together with certificate re-pinning: both own `SSLContext.init()` and represent different trust strategies.

```ts
interface AndroidSslPinningBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  trustAllSslContext?: boolean;
  libraryHooks?: boolean;
  webViewHooks?: boolean;
  dynamicFallback?: boolean;
}
```

The generated trust-manager Java class cannot be unloaded from the VM, but after `agent.stop()` no installed hook refers to it and it no longer changes application behavior.

### `createAndroidRootBypassModule(config): AgentModule`

Hides configured root packages, binaries, build tags, and system properties; replaces root-related `Runtime.exec`, `ProcessBuilder`, and libc `system` calls; and hides matching paths passed to libc `fopen`. Java hooks and native listeners are restored/detached by `agent.stop()`.

```ts
createAndroidRootBypassModule({
  enabled: true,
  javaHooks: true,
  nativeHooks: true,
  packages: ["com.example.root.manager"],
  binaries: ["su", "magisk"],
  properties: { "ro.debuggable": "0" }
});
```

The lists supplied in `packages` and `binaries` replace the built-in lists; `properties` extends or overrides the built-in safe values.

```ts
interface AndroidRootBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  javaHooks?: boolean;
  nativeHooks?: boolean;
  packages?: string[];
  binaries?: string[];
  properties?: Record<string, string>;
  replacementPackage?: string;
  replacementCommand?: string;
}
```

### `withJava(fn, options?): void`

Runs `fn` inside `Java.perform()` when Java is available. If `options.now` is true and `Java.performNow` exists, it uses `Java.performNow()`.

```ts
withJava(() => {
  // Java.use(...) is safe here.
});
```

### `useJavaClass(className, logger?): T | null`

Wraps `Java.use(className)` with logging and error handling.

### `hookJavaMethod(options): boolean`

Hooks a Java method and returns whether the hook was installed.

```ts
hookJavaMethod({
  className: "com.example.Target",
  methodName: "check",
  overload: ["java.lang.String"],
  implementation(value) {
    return false;
  }
});
```

This compatibility helper intentionally returns only a boolean. Use `installJavaMethodHook()` when the caller needs to restore the implementation later.

### `installJavaMethodHook(options): JavaMethodHookHandle | null`

Installs the same Java method replacement and returns an ownership-aware handle. `detach()` immediately makes its wrapper inert, then restores the previous implementation when this handle still owns the method. If a newer user hook owns it, restoration is skipped so that hook is not removed; the inert wrapper safely passes through if it is restored later by that newer hook.

```ts
const hook = installJavaMethodHook({
  className: "com.example.Target",
  methodName: "check",
  implementation() {
    return false;
  }
});

hook?.detach();
```

### `JavaMethodHookHandle`

```ts
interface JavaMethodHookHandle {
  className: string;
  methodName: string;
  overload: string[] | null;
  detach(): void;
  isAttached(): boolean;
}
```

### `WithJavaOptions`

```ts
interface WithJavaOptions {
  logger?: Logger;
  now?: boolean;
}
```

### `HookJavaMethodOptions`

```ts
interface HookJavaMethodOptions {
  className: string;
  methodName: string;
  overload?: string[];
  implementation: JavaMethodImplementation;
  logger?: Logger;
}
```

### `JavaClassWrapper`

Loose wrapper type for dynamic Java classes.

### `JavaMethodImplementation`

```ts
type JavaMethodImplementation = (this: unknown, ...args: unknown[]) => unknown;
```

## Flutter

### `startFlutterBurp(options): InvocationListener[]`

Tracks `getaddrinfo()` for selected hosts and rewrites matching native `connect()` calls to a Burp listener.

```ts
const listeners = startFlutterBurp({
  burpHost: "127.0.0.1",
  burpPort: 8080,
  targets: [{ host: "example.com", port: 443 }]
});
```

Return value is the installed `connect` and `getaddrinfo` listeners. Detach them in teardown when needed.

### `createFlutterBurpModule(config): AgentModule`

Wraps `startFlutterBurp()` as an agent lifecycle module. Set `enabled: false` to keep the configuration present without installing listeners. When enabled, `agent.stop()` detaches every listener installed by the module.

```ts
createFlutterBurpModule({
  enabled: false,
  burpHost: "127.0.0.1",
  burpPort: 8080,
  targets: [{ host: "example.com", port: 443 }]
});
```

`FlutterBurpModuleConfig` contains the same required redirect fields as `FlutterBurpOptions`, plus optional `enabled`; its logger is supplied by the agent runner.

### `FlutterBurpOptions`

```ts
interface FlutterBurpOptions {
  burpHost: string;
  burpPort: number;
  targets: FlutterBurpTarget[];
  logger?: Logger;
}
```

### `FlutterBurpTarget`

```ts
interface FlutterBurpTarget {
  host: string;
  port?: number;
}
```

`port` is metadata for logs/config; the redirect currently matches resolved IP.

### `InterceptHost`

Tracks target host metadata and resolved IPs.

Methods:

- `addResolvedIp(resolvedIp): boolean`
- `hasResolvedIp(resolvedIp): boolean`

## Native

### `findModule(name, logger?): Module | null`

Finds a loaded module with `Process.getModuleByName()`. Logs and returns `null` when missing.

### `findExport(moduleName, exportName, logger?): NativePointer | null`

Finds an export in a named module, or globally when `moduleName` is `null`.

### `attachExport(moduleName, exportName, callbacks, options?): InvocationListener | null`

Finds an export and attaches an interceptor.

```ts
attachExport(null, "open", {
  onEnter(args) {
    console.log(args[0].readUtf8String());
  }
});
```

When `options.required` is true, missing exports or attach errors throw.

### `AttachExportOptions`

```ts
interface AttachExportOptions {
  logger?: Logger;
  required?: boolean;
}
```

### `safeReadUtf8(address, length?, logger?): string | null`

Safely reads a UTF-8 string from a pointer.

### `safeHexdump(address, length, options?, logger?): string | null`

Safely calls Frida `hexdump()` and returns `null` on invalid pointers or read errors.

### `SafeHexdumpOptions`

```ts
interface SafeHexdumpOptions {
  ansi?: boolean;
  header?: boolean;
  offset?: number;
}
```

## Current Agent Module: Bypass SSL

This module lives under `agent/modules/bypass-ssl.ts`. It is part of the current agent, not a public package export.

### `createBypassSslModule(config): AgentModule`

Creates an agent module that:

- optionally installs Flutter Burp native redirect hooks
- optionally hooks a Java detector method and returns a new configured Java object
- detaches native listeners and restores its owned Java detector hook during teardown

### `BypassSslConfig`

```ts
interface BypassSslConfig {
  enabled: boolean;
  flutterBurp?: FlutterBurpBypassConfig;
  securityDetector?: SecurityDetectorBypassConfig;
}
```

### `FlutterBurpBypassConfig`

```ts
interface FlutterBurpBypassConfig {
  enabled: boolean;
  burpHost: string;
  burpPort: number;
  targets: FlutterBurpTarget[];
}
```

### `SecurityDetectorBypassConfig`

```ts
interface SecurityDetectorBypassConfig {
  enabled: boolean;
  className: string;
  methodName: string;
  returnClassName: string;
}
```








