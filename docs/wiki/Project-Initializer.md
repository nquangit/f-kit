# Project Initializer

`frida-new-project` (`bin/frida-new-project.mjs`) scaffolds a new Frida 17 agent project for Android and iOS that depends on `@nquangit/f-kit`. Full reference: [docs/PROJECT_INITIALIZER.md](../PROJECT_INITIALIZER.md).

## Run it

Without installing:

```powershell
node .\bin\frida-new-project.mjs D:\Work\my-agent --name my-agent
```

As a global command for local development:

```powershell
npm run build:lib
npm link
frida-new-project D:\Work\my-agent --install
```

## Options

| Option | Meaning |
|--------|---------|
| `--name <name>` | Package/project name. Default: target directory name |
| `--mode <simple\|structured\|combined>` | Project layout. Default: `combined` |
| `--link <file\|registry\|none>` | How the generated project depends on the kit. Default: `file` |
| `--kit-path <path>` | Path used for the `file:` link (default: this repo) |
| `--force` | Overwrite generated files (existing files are kept otherwise) |
| `--install` / `--no-install` | Run `npm install` afterwards. Default: no install |
| `-h`, `--help` | Print help |

## Modes

| Mode | Entry | Use when |
|------|-------|----------|
| `simple` | `agent/main.js` | Plain JavaScript scripts. The build wrapper injects `Java`, `ObjC` and the `FridaKit` facade (`FridaKit.start({...})`) |
| `structured` | `agent/index.ts` + `agent/config.ts` | Typed, module-oriented agents. Every kit module is wired in `index.ts`; flags live in `config.ts` |
| `combined` (default) | structured files + `agent/scratch.js` | The structured agent plus one plain-JS scratch file run inside the same agent lifecycle |

## Link modes

| `--link` | `@nquangit/f-kit` dependency | Extra files |
|----------|------------------------------|-------------|
| `file` | `file:<kit path>` (from `--kit-path` or this repo) | none |
| `registry` | `^<kit version>` from GitHub Packages | project `.npmrc` with only `@nquangit:registry=https://npm.pkg.github.com` |
| `none` | not added; add it yourself | none |

With `registry`, the `read:packages` token belongs in your user-level `~/.npmrc` (see [Installation](Installation.md#from-github-packages)). With `file`, rebuild the kit (`npm run build:lib`) after changing its `src/`, then rebuild the project.

## What is generated

All modes:

- `package.json` with `typecheck`, `build:agent`, `build:agent:debug`, `dev`, `watch` scripts and Frida build dev dependencies (`frida`, `frida-compile`, `@types/frida-gum`, `typescript`);
- `tsconfig.json`, `.gitignore`, `README.md`;
- `agent/globals.d.ts` (type-only declarations);
- `scripts/build-agent.mjs`, `scripts/dev.mjs`;
- `docs/PROJECT_SETUP.md` plus copies of the kit's top-level `docs/*.md` (this wiki folder is not copied).

Per mode:

- `simple`: `agent/main.js`, `examples/android-method-hook.js`;
- `structured`: `agent/config.ts`, `agent/index.ts`, `examples/android-method-hook.ts`, `examples/flutter-burp.ts`;
- `combined`: the structured files plus `agent/scratch.js`.

Generated defaults: passive analysis on (app-owned native modules, 500 ms delay, deep scans off); file-I/O monitor, detection hooks, root bypass, CA re-pinning, Java SSL-pinning bypass, iOS SSL-pinning bypass, iOS jailbreak bypass and Flutter/Burp present but disabled. The `$fk` REPL namespace is installed in every mode.

## Inside the generated project

```powershell
npm install
npm run typecheck
npm run build:agent          # dist/agent.js
npm run build:agent:debug    # dist/agent.debug.js
npm run dev -- -U -f <package.name>
npm run dev -- -H 127.0.0.1:27042 -n <process.name> --runtime=v8
```

Structured and combined modes load `agent/index.ts` directly (Frida 17 compiles and watches TypeScript). Simple mode does an initial debug build, watches `agent/main.js` and reloads `dist/agent.debug.js`. Pass `--no-auto-reload` to Frida to turn reload off.

Simple mode can bundle another plain-JS entry:

```powershell
npm run build:agent -- examples/android-method-hook.js
```

Projects generated earlier pick up kit changes through the dependency, so changes to the kit's public API, `simple.ts`, `repl.ts` or `scripts/*.mjs` affect them.
