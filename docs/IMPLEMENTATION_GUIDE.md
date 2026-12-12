# Implementation Guide

This guide explains how to build this library, keep the compiled `lib/` output ready for reuse, and import it from another Frida TypeScript project.

## Build This Project

From this directory:

```powershell
npm install
npm run typecheck
npm run build:lib
npm run build:agent
npm run build:agent:debug
npm run smoke
```

Important outputs:

- `lib/`: reusable ESM package output used by other projects.
- `lib/**/*.d.ts`: TypeScript declarations for autocomplete and typechecking.
- `dist/agent.js`: bundled current agent.
- `dist/agent.debug.js`: bundled current agent with embedded source-map data.

Reusable source is grouped under `src/core/`, `src/android/`, `src/ios/`, `src/flutter/`, `src/native/`, and `src/analyze/`. The smoke run checks the iOS public surface, Objective-C parsing and REPL behavior without an Objective-C runtime, iOS module idle behavior, and iOS app-module path classification.

Run `npm run build:lib` again after every change under `src/` before using the library from another project.

## Store And Reuse The Library

The package name is `@nquangit/f-kit`. Its package entrypoints point to `lib/`, so the library must be built before another project imports it.

Fastest scaffold path:

```powershell
node .\bin\frida-new-project.mjs D:\Path\To\Another\FridaProject --name another-frida-project
```

See [Project Initializer](PROJECT_INITIALIZER.md) for all options.

Recommended local install from another project:

```powershell
cd D:\Path\To\Another\FridaProject
npm install --save-dev D:\Me\PEN\Mobile\frida_base
```

Alternative development link:

```powershell
cd D:\Me\PEN\Mobile\frida_base
npm link

cd D:\Path\To\Another\FridaProject
npm link @nquangit/f-kit
```

Alternative tarball:

```powershell
cd D:\Me\PEN\Mobile\frida_base
npm run build:lib
npm pack

cd D:\Path\To\Another\FridaProject
npm install --save-dev D:\Me\PEN\Mobile\frida_base\nquangit-f-kit-0.2.0.tgz
```

## Minimal Consumer Project

The initializer defaults to combined mode, providing the structured TypeScript workflow plus `agent/scratch.js`:

```powershell
node .\bin\frida-new-project.mjs D:\Path\To\Another\FridaProject --name another-frida-project
cd D:\Path\To\Another\FridaProject
npm install
npm run dev -- -U -f <package.name>
```

Edit `agent/scratch.js` for quick experiments and keep reusable code in TypeScript modules. For the standalone JavaScript workflow, initialize with `--mode simple`; its generated builder injects `Java`, `ObjC`, and `FridaKit` into `agent/main.js`.

The other project should also be a Frida TypeScript project with `frida-compile`, TypeScript, and Frida Gum types.

```json
{
  "type": "module",
  "scripts": {
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "build:agent": "frida-compile agent/index.ts -o dist/agent.js -c",
    "build:agent:debug": "frida-compile agent/index.ts -o dist/agent.debug.js"
  },
  "devDependencies": {
    "@nquangit/f-kit": "file:D:/Me/PEN/Mobile/frida_base",
    "@types/frida-gum": "^19.0.2",
    "frida-compile": "^19.0.5",
    "typescript": "^5.9.3"
  }
}
```

Example `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "Node16",
    "moduleResolution": "Node16",
    "strict": true,
    "noEmit": true,
    "types": ["frida-gum"],
    "skipLibCheck": true,
    "esModuleInterop": true
  },
  "include": ["agent/**/*.ts"]
}
```

Example `agent/index.ts` in the other project:

```ts
import {
  LogLevel,
  createLogger,
  runAgent,
  type AgentModule
} from "@nquangit/f-kit";
import { Java, withJava } from "@nquangit/f-kit/android";
import { withObjC } from "@nquangit/f-kit/ios";
import { createFlutterBurpModule } from "@nquangit/f-kit/flutter";

const logger = createLogger("other-project");

const androidModule: AgentModule = {
  name: "android-ready",
  setup(context) {
    withJava(() => {
      context.logger.info("Java is ready");
    }, { logger: context.logger });
  }
};

const iosModule: AgentModule = {
  name: "ios-ready",
  setup(context) {
    withObjC(() => context.logger.info("Objective-C is ready"), { logger: context.logger });
  }
};

const flutterBurpModule = createFlutterBurpModule({
  enabled: false,
  burpHost: "127.0.0.1",
  burpPort: 8080,
  targets: [{ host: "example.com", port: 443 }]
});

logger.info("booting");

runAgent({
  name: "other-project-agent",
  logLevel: LogLevel.Debug,
  mirrorLogsToHost: false
}, [
  androidModule,
  iosModule,
  flutterBurpModule
]);
```

Build and load:

```powershell
npm run typecheck
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
# iOS:
frida -U -f <bundle.id> -l dist/agent.js
```

## Import Paths

Use the smallest import path that matches the helper:

```ts
import { createLogger, runAgent } from "@nquangit/f-kit";
import { Java, withJava, hookJavaMethod } from "@nquangit/f-kit/android";
import { ObjC, withObjC, hookObjCMethod } from "@nquangit/f-kit/ios";
import { startFlutterBurp } from "@nquangit/f-kit/flutter";
import { attachExport, safeReadUtf8 } from "@nquangit/f-kit/native";
```

## Current Agent

This repository also contains its own active agent:

- `agent/index.ts`: starts runtime, Android, the `ios-objc` readiness module, and bypass modules.
- `agent/config.ts`: central config for current target values.
- `agent/modules/bypass-ssl.ts`: converted `bypass_ssl.ts` logic using the library helpers.

Build the current agent with:

```powershell
npm run build:agent
```

Then load `dist/agent.js`.

