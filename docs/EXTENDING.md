# Extending The Library

Use this guide when adding new functions or modules to `@nquangit/f-kit`.

## Design Rules

- Keep reusable logic under `src/`.
- Keep target-specific values under `agent/config.ts` or the consuming project's config.
- Keep current-agent-only logic under `agent/modules/`.
- Export public helpers from the closest `index.ts`, then from `src/index.ts` only when they should be part of the top-level package.
- Prefer typed options objects over long positional argument lists.
- Return teardown functions or `InvocationListener[]` for hooks that can be detached.
- Use `context.logger` or `createLogger("namespace")`; do not write raw `console.log()` in reusable helpers unless absolutely necessary.
- Avoid Android application log APIs; default logging should stay in the Frida console.

## Add A Core Helper

1. Create the helper under `src/core/`.
2. Export it from `src/core/index.ts`.
3. If it is useful globally, it becomes available from `@nquangit/f-kit` through `src/index.ts`.
4. Add docs to `docs/API_REFERENCE.md`.
5. Run:

```powershell
npm run typecheck
npm run build:lib
npm run build:agent
```

Example shape:

```ts
import { createLogger, type Logger } from "./logger.js";

export interface MyCoreOptions {
  logger?: Logger;
}

export function myCoreHelper(options: MyCoreOptions = {}): void {
  const logger = options.logger ?? createLogger("core.my-helper");
  logger.debug("helper called");
}
```

## Add An Android Helper

1. Create the helper under `src/android/`.
2. In library source, import `frida-java-bridge` explicitly. In consumer projects, import `Java` from `@nquangit/f-kit` or `@nquangit/f-kit/android` when using kit helpers.
3. Use `withJava()` for class access unless the caller is already inside `Java.perform()`.
4. Export it from `src/android/index.ts`.
5. Document it under the Android section.

Recommended shape:

```ts
import Java from "frida-java-bridge";
import { withJava } from "./java.js";
import { createLogger, type Logger } from "../core/logger.js";

export interface MyAndroidOptions {
  className: string;
  logger?: Logger;
}

export function installMyAndroidHook(options: MyAndroidOptions): void {
  const logger = options.logger ?? createLogger("android.my-hook");

  withJava(() => {
    const target = Java.use(options.className);
    logger.info("class ready", { className: options.className, target: target.$className });
  }, { logger });
}
```

## Add An iOS Helper

1. Create the helper under `src/ios/`.
2. In library source, import `ObjC` from `./objc.js` so every helper shares the kit's `frida-objc-bridge` instance.
3. Use `withObjC()` for guarded Objective-C access and `hookObjCMethod()` for method hooks.
4. Return the `InvocationListener` or a teardown function for anything installed.
5. Export the helper from `src/ios/index.ts`.
6. Document it under the iOS section.

Recommended shape:

```ts
import { createLogger, type Logger } from "../core/logger.js";
import { ObjC, hookObjCMethod, withObjC } from "./objc.js";

export interface MyIosOptions {
  className: string;
  method: string;
  logger?: Logger;
}

export function installMyIosHook(options: MyIosOptions): InvocationListener | null {
  const logger = options.logger ?? createLogger("ios.my-hook");
  return withObjC(() => {
    logger.debug("Objective-C runtime ready", { available: ObjC.available });
    return hookObjCMethod({
      className: options.className,
      method: options.method,
      callbacks: { onEnter() { logger.debug("entered"); } },
      logger
    });
  }, { logger }) ?? null;
}
```

## Add A Flutter Helper

1. Create the helper under `src/flutter/`.
2. Export it from `src/flutter/index.ts`.
3. Keep host/IP/package values in options, not in code.
4. Return `InvocationListener[]` when native hooks are installed.
5. Document teardown expectations.

Recommended shape:

```ts
import { createLogger, type Logger } from "../core/logger.js";

export interface MyFlutterOptions {
  logger?: Logger;
}

export function installMyFlutterHook(options: MyFlutterOptions = {}): InvocationListener[] {
  const logger = options.logger ?? createLogger("flutter.my-hook");
  const listeners: InvocationListener[] = [];
  logger.info("installing Flutter hook");
  return listeners;
}
```

## Add An Analyze Helper

1. Create reusable analysis helpers under `src/analyze/`.
2. Keep passive analysis separate from behavior-changing hooks.
3. Export public helpers from `src/analyze/index.ts` and `src/index.ts`.
4. Keep default generated hooks observe-only unless a target-specific module intentionally bypasses behavior.
## Add A Native Helper

1. Create the helper under `src/native/`.
2. Use `findModule()`, `findExport()`, and `attachExport()` when possible.
3. Use `safeReadUtf8()` and `safeHexdump()` for pointer reads.
4. Export it from `src/native/index.ts`.
5. Return listeners or teardown functions for hooks.

Recommended shape:

```ts
import { attachExport } from "./hooks.js";
import { createLogger, type Logger } from "../core/logger.js";

export interface MyNativeOptions {
  moduleName: string | null;
  exportName: string;
  logger?: Logger;
}

export function installMyNativeHook(options: MyNativeOptions): InvocationListener | null {
  const logger = options.logger ?? createLogger("native.my-hook");
  return attachExport(options.moduleName, options.exportName, {
    onEnter(args) {
      logger.debug("entered", { firstArg: args[0] });
    }
  }, { logger });
}
```

## Add A Current-Agent Module

Use this when the logic is target-specific and should not become part of the public library.

1. Create `agent/modules/<name>.ts`.
2. Define a config interface.
3. Export `create<Name>Module(config): AgentModule`.
4. Add config values to `agent/config.ts`.
5. Add the module to the array in `agent/index.ts`.

Recommended shape:

```ts
import { type AgentModule } from "../../src/index.js";

export interface MyModuleConfig {
  enabled: boolean;
}

export function createMyModule(config: MyModuleConfig): AgentModule {
  return {
    name: "my-module",
    enabled: config.enabled,
    setup(context) {
      context.logger.info("module enabled");
    }
  };
}
```

## Export Checklist

For public package helpers:

- `src/<area>/<helper>.ts` contains implementation.
- `src/<area>/index.ts` exports it.
- `src/index.ts` exports the area if top-level access is wanted.
- `package.json` has an export entry when the area is imported as `@nquangit/f-kit/<area>`.
- `docs/API_REFERENCE.md` documents types, parameters, return values, and teardown behavior.

For current-agent-only helpers:

- Do not add them to `src/index.ts`.
- Keep target values in `agent/config.ts`.
- Document only in the Current Agent section.

## Verification Checklist

Run this after every expansion:

```powershell
npm run typecheck
npm run build:lib
npm run build:agent
npm run build:agent:debug
npm run smoke
```

The smoke script stages bridge dependencies in `scripts/smoke.mjs`. When library source imports another bridge package, add its package name to `bridgePackages` or the isolated smoke bundle will not contain it.

Also verify that expected output files exist:

- `lib/index.js`
- `lib/index.d.ts`
- `dist/agent.js`
- `dist/agent.debug.js`

## Documentation Checklist

When adding a function:

- Add a short example.
- State whether it is public package API or current-agent-only.
- State whether it writes logs, installs hooks, returns listeners, or mutates runtime behavior.
- State how target-specific values are configured.
- State teardown expectations.

## Common Mistakes To Avoid

- Hard-coding target package names, hostnames, IPs, ports, or class names in `src/`.
- In library source, calling Java APIs without importing `frida-java-bridge`; in consumer projects, importing `Java` directly from `frida-java-bridge` while also using kit helpers.
- Returning nothing from hook installers that need cleanup.
- Calling `console.log()` directly instead of using the logger.
- Adding a new file but forgetting to export it from the local `index.ts`.
- Building only `dist/agent.js` and forgetting to rebuild `lib/` before another project imports the package.



