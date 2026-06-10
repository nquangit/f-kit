# Project Initializer

`frida-new-project` creates a new Frida 17+ TypeScript project that imports this library.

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

- `package.json` with build scripts and a local `file:` link to `@cinna/frida-kit`
- direct Frida TypeScript build dependencies; Java bridge access comes through `@cinna/frida-kit` to avoid duplicate bridge instances
- `tsconfig.json`
- `.gitignore`
- `agent/config.ts`
- `agent/index.ts`
- `scripts/build-agent.mjs`
- `examples/android-method-hook.ts`
- `examples/flutter-burp.ts`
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

