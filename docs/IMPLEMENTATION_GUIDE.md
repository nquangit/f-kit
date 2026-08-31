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
```

Important outputs:

- `lib/`: reusable ESM package output used by other projects.
- `lib/**/*.d.ts`: TypeScript declarations for autocomplete and typechecking.
- `dist/agent.js`: bundled current agent.
- `dist/agent.debug.js`: bundled current agent with embedded source-map data.

Run `npm run build:lib` again after every change under `src/` before using the library from another project.

## Store And Reuse The Library

The package name is `@cinna/frida-kit`. Its package entrypoints point to `lib/`, so the library must be built before another project imports it.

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
npm link @cinna/frida-kit
```

Alternative tarball:

```powershell
cd D:\Me\PEN\Mobile\frida_base
npm run build:lib
npm pack

cd D:\Path\To\Another\FridaProject
npm install --save-dev D:\Me\PEN\Mobile\frida_base\cinna-frida-kit-0.1.0.tgz
```

## Minimal Consumer Project

For the lowest-friction workflow, use the initializer's default simple mode:

```powershell
node .\bin\frida-new-project.mjs D:\Path\To\Another\FridaProject --name another-frida-project
cd D:\Path\To\Another\FridaProject
npm install
npm run build:agent
```

Edit `agent/main.js`; the generated builder injects `Java` and `FridaKit`, embeds the untouched JavaScript with a useful virtual filename, and bundles the bridge and typed components. Use `--mode structured` for the TypeScript project described below.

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
    "@cinna/frida-kit": "file:D:/Me/PEN/Mobile/frida_base",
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
} from "@cinna/frida-kit";
import { Java, withJava } from "@cinna/frida-kit/android";
import { startFlutterBurp } from "@cinna/frida-kit/flutter";

const logger = createLogger("other-project");

const androidModule: AgentModule = {
  name: "android-ready",
  setup(context) {
    withJava(() => {
      context.logger.info("Java is ready");
    }, { logger: context.logger });
  }
};

const flutterBurpModule: AgentModule = {
  name: "flutter-burp",
  setup(context) {
    const listeners = startFlutterBurp({
      burpHost: "127.0.0.1",
      burpPort: 8080,
      targets: [{ host: "example.com", port: 443 }],
      logger: context.logger
    });

    return () => {
      for (const listener of listeners) {
        listener.detach();
      }
    };
  }
};

logger.info("booting");

runAgent({
  name: "other-project-agent",
  logLevel: LogLevel.Debug,
  mirrorLogsToHost: false
}, [
  androidModule,
  flutterBurpModule
]);
```

Build and load:

```powershell
npm run typecheck
npm run build:agent
frida -U -f <package.name> -l dist/agent.js
```

## Import Paths

Use the smallest import path that matches the helper:

```ts
import { createLogger, runAgent } from "@cinna/frida-kit";
import { Java, withJava, hookJavaMethod } from "@cinna/frida-kit/android";
import { startFlutterBurp } from "@cinna/frida-kit/flutter";
import { attachExport, safeReadUtf8 } from "@cinna/frida-kit/native";
```

## Current Agent

This repository also contains its own active agent:

- `agent/index.ts`: starts runtime, Android, and bypass modules.
- `agent/config.ts`: central config for current target values.
- `agent/modules/bypass-ssl.ts`: converted `bypass_ssl.ts` logic using the library helpers.

Build the current agent with:

```powershell
npm run build:agent
```

Then load `dist/agent.js`.

