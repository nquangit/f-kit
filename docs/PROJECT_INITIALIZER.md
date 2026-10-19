# Project Initializer

`frida-new-project` creates either a simple Frida 17+ JavaScript project or a structured TypeScript project that imports this library. Simple mode is the default.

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

Simple mode creates `agent/main.js`, editor declarations for the injected `Java` and `FridaKit` identifiers, and a builder that wraps ordinary JavaScript with the Frida 17 bridge and typed simple API. Structured mode creates the original `agent/config.ts` and `agent/index.ts` module workflow.

Both modes create:

- `package.json` with build scripts and a local `file:` link to `@cinna/frida-kit`
- direct Frida TypeScript build dependencies; Java bridge access comes through `@cinna/frida-kit` to avoid duplicate bridge instances
- `tsconfig.json`
- `.gitignore`
- `scripts/build-agent.mjs`
- `docs/PROJECT_SETUP.md`
- copied library docs under `docs/`
- `README.md`

Existing files are kept by default. Use `--force` to overwrite generated files.

## Usage

```powershell
frida-new-project [project-dir] [options]
```

Options:

- `--name <name>`: package/project name. Defaults to the target directory name.
- `--mode <simple|structured>`: select the project experience. Default is `simple`.
- `--force`: overwrite generated files.
- `--install`: run `npm install` after scaffolding.
- `--no-install`: skip install. This is the default.
- `--link <file|none>`: choose dependency link mode. Default is `file`.
- `--kit-path <path>`: override the path used in the `@cinna/frida-kit` file link.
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

Load the generated agent:

```powershell
frida -U -f <package.name> -l dist/agent.js
```

In simple mode, build another plain JavaScript entrypoint with:

```powershell
npm run build:agent -- examples/android-method-hook.js
```

## Local Link Behavior

By default the generated `package.json` includes:

```json
"@cinna/frida-kit": "file:D:/Me/PEN/Mobile/frida_base"
```

This keeps the generated project tied to your local library source. After changing library code under `src/`, rebuild the library:

```powershell
cd D:\Me\PEN\Mobile\frida_base
npm run build:lib
```

Then rebuild the generated project.

