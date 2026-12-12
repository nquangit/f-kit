# Installation

Requirements: Node.js (CI uses 22), the `frida` CLI (frida-tools) on the host, and a matching `frida-server` or Gadget on the device. Python with frida-tools 14.x is needed only for `fk-repl`.

## From source

```powershell
git clone https://github.com/nquangit/f-kit.git
cd f-kit
npm install
npm run typecheck
npm run build:lib          # src/ -> lib/ (.js + .d.ts)
npm run build:agent        # agent/index.ts -> dist/agent.js (minified)
npm run build:agent:debug  # -> dist/agent.debug.js (source maps)
npm run smoke              # device-free check on a local process
```

Use the built library from another project with a local link:

```json
"devDependencies": {
  "@nquangit/f-kit": "file:D:/path/to/f-kit"
}
```

After changing `src/`, run `npm run build:lib` again, then rebuild the consuming project. `frida-new-project` writes this link for you (see [Project Initializer](Project-Initializer.md)).

## From GitHub Packages

The package is public on `https://npm.pkg.github.com`. GitHub Packages' npm registry requires a token for every install, even for public packages: any GitHub account works, using a classic personal access token with `read:packages`.

1. Create a **classic** personal access token with `read:packages` (fine-grained tokens are not supported by the GitHub npm registry).
2. Put the auth line in your **user-level** `~/.npmrc`, never in a project:

   ```ini
   //npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
   ```

   ```powershell
   $env:NODE_AUTH_TOKEN = "<classic PAT with read:packages>"
   ```

3. In the consuming project, map only the `@nquangit` scope and install:

   ```powershell
   Set-Content .npmrc "@nquangit:registry=https://npm.pkg.github.com"
   npm install --save-dev @nquangit/f-kit
   ```

   `frida-java-bridge`, `frida-objc-bridge` and other dependencies still come from npmjs.org.

`frida-new-project <dir> --link registry` generates the project `.npmrc` and a `^<version>` dependency.

In another repository's GitHub Actions, `GITHUB_TOKEN` can install the package only after that repository is granted read access in the package settings; otherwise use a `read:packages` token secret.

## Imports

```ts
import { Java, ObjC, runAgent, createLogger, type AgentModule } from "@nquangit/f-kit";
import { withJava } from "@nquangit/f-kit/android";
import { hookObjCMethod, withObjC } from "@nquangit/f-kit/ios";
import { createFlutterBurpModule } from "@nquangit/f-kit/flutter";
import { attachExport } from "@nquangit/f-kit/native";
import { createPassiveAnalysisModule } from "@nquangit/f-kit/analyze";
```

Import `Java` and `ObjC` from the kit, not from `frida-java-bridge` / `frida-objc-bridge` directly, so your code and the kit helpers share one bridge instance.

## Version alignment

Keep these on the same Frida version:

- host `frida` CLI / frida-tools;
- the `frida` npm package (pulled in through `frida-compile`, used by `scripts/build-agent.mjs` and `scripts/smoke.mjs`);
- `frida-server` or Gadget on the target.

Check the host side:

```powershell
npm run doctor
```

`doctor` prints the `frida` CLI version, the installed `frida`, `frida-compile`, `frida-java-bridge` and `frida-objc-bridge` package versions, and whether `frida-ls-devices` and `frida-ps -U` work. It warns when the CLI and the `frida` package differ in major.minor. It does not query the `frida-server` version; check that on the device.
