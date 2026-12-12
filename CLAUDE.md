# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`@cinna/frida-kit`: a reusable Frida 17+ TypeScript library (`src/` → `lib/`), a sample agent that uses it (`agent/` → `dist/`), and a project initializer (`bin/frida-new-project.mjs`). Coding style, naming and commit rules are in `AGENTS.md`. Read it too.

## Commands

```powershell
npm run typecheck          # tsc --noEmit over src/, agent/, examples/
npm run build:lib          # src/ -> lib/ (.js + .d.ts + maps), via tsconfig.lib.json
npm run build:agent        # agent/index.ts -> dist/agent.js (terser, no source maps)
npm run build:agent:debug  # -> dist/agent.debug.js (source maps, no compression)
npm run watch              # rebuild dist/agent.debug.js on change
npm run dev -- -U -f <package.name>   # runs `frida -l agent/index.ts <args>` (Frida compiles TS directly)
node scripts/build-agent.mjs release path\to\other.js   # bundle another entry; a .js entry is built in "simple" (legacy) mode
```

There is no test runner. Verification = `typecheck` + `build:lib` + `build:agent` all clean, plus a manual run on a device (`frida -U -f <pkg> -l dist/agent.js`). New behavior gets an example in `examples/` or a manual check written up in `docs/`.

## Architecture

**Module/agent model (`src/core/agent.ts`).** `runAgent(config, modules)` sets up the logger, creates the RPC state and registers `rpc.exports.unload`. It then calls each `AgentModule.setup(context)` in order. Each module gets its own namespaced logger. If setup throws, the error is logged and the other modules still load. If setup returns a function, that function becomes a teardown, and teardowns run in reverse order on `stop()`/unload. Every feature (SSL bypass, root bypass, passive analysis, Flutter/Burp…) is shipped as a `create*Module(config)` factory that returns an `AgentModule`. Write new features the same way.

**Library domains (`src/`).** Each folder has an `index.ts` barrel, and `src/index.ts` re-exports them all. `package.json` `exports` publishes the subpaths `./core`, `./android`, `./flutter`, `./native` and `./analyze`. A new public symbol must be exported from its domain `index.ts`. A new domain also needs a `package.json` `exports` entry.
- `core/`: agent runner, logger (console-only, ANSI colors), config/runtime info, RPC state, JSON serialization, guards (`safeCall`).
- `android/`: `Java` bridge (from `frida-java-bridge`) and `withJava`, plus JNI registration monitor, root bypass, SSL-pinning bypass and CA re-pinning modules. Consumers must import `Java` from this kit so that kit helpers and user code share **one** bridge instance.
- `flutter/`: Flutter/BoringSSL → Burp redirection (`startFlutterBurp`, `createFlutterBurpModule`).
- `native/`: module/export lookup, attach helpers, safe memory reads/hexdump.
- `analyze/`: passive analysis, file-I/O monitor, detection hooks. These are spawn-safe by default. Deep scans are opt-in.

**Two consumer-facing facades built on the library:**
- `src/simple.ts`: `createSimpleApi()`, the `FridaKit.start({...})` facade for plain-JS projects. `scripts/build-agent.mjs` builds a `.js` entry by wrapping its source in a bootstrap. The bootstrap injects `Java` and `FridaKit`, then runs the source with `Script.evaluate`.
- `src/repl.ts`: `installReplApi(context)`, which installs the `$fk` global for the Frida REPL (`$fk.help()`, `$fk.native.*`, …). It does not overwrite an existing global, and its helpers install no hooks unless called. `src/repl-browse.ts` builds `$fk.mods` and `$fk.classes`. These are lazy Proxy trees whose `ownKeys` feed frida-tools' tab completer, which calls `Object.getOwnPropertyNames` on the expression before the dot, and whose `toJSON` keeps printing them cheap. It also points the REPL's global `Java` at the kit's bridge instance.

**Agent (`agent/`).** `agent/index.ts` wires a few inline modules and `agent/modules/bypass-ssl.ts`. That module combines Flutter/Burp with a target-specific security-detector hook. Target values (hosts, ports, class names) belong in `agent/config.ts`, not in `src/`.

**Initializer (`bin/frida-new-project.mjs`).** It generates a new project in `simple`, `structured` or `combined` mode (default: combined). The generated project depends on this repo through `file:<kitRoot>`, and the script also copies `docs/`. So changes to the public API in `src/`, or to `simple.ts`, `repl.ts` or `scripts/*.mjs`, affect projects generated earlier. `docs/PROJECT_INITIALIZER.md` describes what each mode generates.

## Conventions worth knowing

- Relative TS imports use `.js` extensions (`module: Node16`, `isolatedModules`).
- Hooks return teardown functions or `InvocationListener[]`. Reusable code logs through `createLogger`/`context.logger`, never raw `console.log`.
- `certRepinning` and `sslPinningBypass` are two alternative TLS strategies. Enable only one.
- `docs/EXTENDING.md` has the step-by-step checklist for adding a helper in each domain. Also update `docs/API_REFERENCE.md` when the public API changes.
- Keep the versions aligned: the host `frida` CLI, the `frida` npm package (it comes in transitively through `frida-compile` and is used by `scripts/build-agent.mjs`) and the target `frida-server`/Gadget.
