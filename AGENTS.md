# Repository Guidelines

## Project Structure & Module Organization

This repository is a TypeScript Frida 17+ helper kit and agent scaffold. Library source lives in `src/`, organized by domain: `core/`, `android/`, `ios/`, `flutter/`, `native/`, `analyze/`, and `types/`. The runnable Frida agent entry point is `agent/index.ts`, with agent modules under `agent/modules/` and runtime settings in `agent/config.ts`. Example scripts are in `examples/`, documentation is in `docs/`, build helpers are in `scripts/`, and the project initializer CLI is `bin/frida-new-project.mjs`. Generated output goes to `lib/` for the reusable package and `dist/` for bundled agent files.

## Build, Test, and Development Commands

- `npm install`: install TypeScript, Frida compile tooling, and Frida bridge dependencies.
- `npm run typecheck`: run strict TypeScript checks without emitting files.
- `npm run build:lib`: compile `src/**/*.ts` to `lib/` with declarations and source maps.
- `npm run build:agent`: bundle `agent/index.ts` into compressed `dist/agent.js`.
- `npm run build:agent:debug`: bundle `dist/agent.debug.js` with source maps and no compression.
- `npm run watch`: continuously rebuild the agent with `frida-compile`.

Load a built agent with `frida -U -f <package.name> -l dist/agent.js`.

## Coding Style & Naming Conventions

Use ES modules and include `.js` extensions in relative TypeScript imports, matching the existing `Node16` module configuration. Keep `strict` TypeScript clean and prefer explicit exported types for public helpers. Use two-space indentation, double quotes, semicolons, and `camelCase` for functions and variables. Classes, interfaces, type aliases, and enums use `PascalCase`; files use lower-case descriptive names such as `bypass-ssl.ts` or `android-method-hook.ts`.

## Testing Guidelines

There is no dedicated test runner configured yet. Treat `npm run typecheck`, `npm run build:lib`, and the relevant agent build command as the required verification path. When adding behavior, include a focused example in `examples/` or a documented manual validation path in `docs/` until automated tests are introduced.

## Commit & Pull Request Guidelines

Git history currently uses short imperative summaries, for example `add analyze module` and `fix Java error & enhance`. Keep commits concise and scoped to one logical change. Pull requests should describe the changed Frida behavior, list the verification commands run, link related issues when available, and include screenshots or console output when logging, CLI behavior, or generated bundles change.

## Security & Configuration Tips

Do not commit target app secrets, device-specific identifiers, or private certificates. Keep generated `dist/` and `lib/` changes intentional, and verify host Frida tooling remains compatible with the target `frida-server` or Gadget version.
