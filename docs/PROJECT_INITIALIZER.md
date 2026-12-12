# Project Initializer

`frida-new-project` creates an Android/iOS simple JavaScript, structured TypeScript, or combined project. Combined mode is the complete structured workflow plus one plain-JavaScript scratch file, and is the default.

Tool credit: nquangit.

## Register The Command

From this repository:

```powershell
npm run build:lib
npm link
```

Then the command is available:

```powershell
frida-new-project D:\Work\my-agent --name my-agent
```

You can also run it without linking:

```powershell
node .\bin\frida-new-project.mjs D:\Work\my-agent --name my-agent
```

## What It Creates

Simple mode creates `agent/main.js`, editor declarations for the injected `Java`, `ObjC`, and `FridaKit` identifiers, and a builder that wraps ordinary JavaScript with the Frida 17 bridges and typed simple API. Structured mode creates the multi-file `agent/config.ts` and `agent/index.ts` workflow. Combined mode creates all structured files and adds `agent/scratch.js`, imported into the same agent lifecycle. Generated config keeps the file-I/O monitor disabled and limits passive native-module reporting to app-owned paths by default.

All modes create:

- `package.json` with build scripts and a local `file:` link to `@nquangit/f-kit` (or a registry version with `--link registry`)
- direct Frida TypeScript build dependencies; Java and ObjC bridge access comes through `@nquangit/f-kit` to avoid duplicate bridge instances
- `tsconfig.json`
- `agent/globals.d.ts`, containing type-only editor/compiler declarations and no runtime behavior
- `.gitignore`
- `scripts/build-agent.mjs`
- `scripts/dev.mjs`
- `docs/PROJECT_SETUP.md`
- copied library docs under `docs/`
- `README.md`

All generated agents expose `$fk` directly in Frida's REPL. Run `$fk.help()` after the agent is loaded to list available commands. Use `$fk.objc.<Class>.<method>.trace()` and `$fk.ios` for ObjC hooks, app info, classes, methods, and instances; `.otrace` and `.classes` are the matching quick commands.

Existing files are kept by default. Use `--force` to overwrite generated files.

Generated simple, structured, and combined agents include disabled Android root bypass, certificate re-pinning, and broad Java SSL-pinning bypass configuration. Set `certRepinning.enabled` to `true` and point `certificatePath` at a readable target-device CA when you want re-pinning. Alternatively set `sslPinningBypass.enabled` to `true` to install trust-all and common library hooks. Do not enable both TLS strategies together. The heuristic `dynamicFallback` remains off unless explicitly enabled.

They also include disabled `iosSslPinningBypass` and `iosJailbreakBypass` configuration. iOS modules idle when ObjC is unavailable, while Android modules idle without Java. Passive analysis includes both platforms by default through `includeAndroid: true` and `includeIos: true`.

## Usage

```powershell
frida-new-project [project-dir] [options]
```

Options:

- `--name <name>`: package/project name. Defaults to the target directory name.
- `--mode <simple|structured|combined>`: select the project experience. Default is `combined`.
- `--force`: overwrite generated files.
- `--install`: run `npm install` after scaffolding.
- `--no-install`: skip install. This is the default.
- `--link <file|registry|none>`: choose dependency link mode. Default is `file`. `registry` depends on `@nquangit/f-kit@^<kit version>` from the private GitHub Packages registry and writes a project `.npmrc` with only the `@nquangit` scope mapping; the `read:packages` token stays in your user-level `~/.npmrc` (see [Publishing](PUBLISHING.md)).
- `--kit-path <path>`: override the path used in the `@nquangit/f-kit` file link.
- `-h`, `--help`: print CLI help.

## Examples

Create a project and install dependencies:

```powershell
frida-new-project D:\Work\mobile-agent --name mobile-agent --install
```

Create the structured TypeScript scaffold:

```powershell
frida-new-project D:\Work\typed-agent --name typed-agent --mode structured
```

Create structured TypeScript plus one JavaScript scratch file:

```powershell
frida-new-project D:\Work\combined-agent --name combined-agent --mode combined
```

Create files only:

```powershell
frida-new-project D:\Work\mobile-agent --name mobile-agent
```

Initialize the current directory:

```powershell
frida-new-project . --name current-agent
```

Use a specific kit path:

```powershell
frida-new-project D:\Work\mobile-agent --kit-path D:\Me\PEN\Mobile\frida_base
```

## Generated Build Flow

Inside the generated project:

```powershell
npm install
npm run typecheck
npm run build:agent
npm run build:agent:debug
```

For development, pass any normal Frida arguments after `--`:

```powershell
npm run dev -- -U -f <package.name>
npm run dev -- -H 127.0.0.1:27042 -n <process.name> --runtime=v8
```

Arguments are not parsed or filtered by the dev runner. Structured and combined mode load `agent/index.ts` directly so Frida 17 compiles and watches its dependency graph. Simple mode performs an initial debug build, watches `agent/main.js`, and loads `dist/agent.debug.js` with Frida auto-reload.

Passive analysis is generated with a short startup delay and a safe scan profile. Native export/import/symbol scans and Java-wide enumeration are off by default so analysis does not block or destabilize spawn on sensitive processes. They remain individually configurable in `agent/config.ts` or the simple `FridaKit.start()` options.

Extra options such as `--runtime=v8`, `-H`, `-O`, additional `-l`, and `-e` remain available. Passing Frida's own `--no-auto-reload` option intentionally disables reload.

Direct `.ts` loading is an official Frida 17 REPL feature powered by `frida.Compiler`; see the [Frida bridges guide](https://frida.re/docs/bridges/) and [Frida 17 release notes](https://frida.re/news/2025/05/17/frida-17-0-0-released/).

Load the generated agent:

```powershell
frida -U -f <package.name> -l dist/agent.js
```

For iOS, use the app bundle ID as `<package.name>`:

```powershell
frida -U -f <bundle.id> -l dist/agent.js
```

In simple mode, build another plain JavaScript entrypoint with:

```powershell
npm run build:agent -- examples/android-method-hook.js
```

## Local Link Behavior

By default the generated `package.json` includes:

```json
"@nquangit/f-kit": "file:D:/Me/PEN/Mobile/frida_base"
```

This keeps the generated project tied to your local library source. After changing library code under `src/`, rebuild the library:

```powershell
cd D:\Me\PEN\Mobile\frida_base
npm run build:lib
```

Then rebuild the generated project.
