# Publishing

`@nquangit/f-kit` is published to the GitHub Packages npm registry (`https://npm.pkg.github.com`) from the public repository `github.com/nquangit/f-kit`. The package is public (switched from private on 2026-12-12; this cannot be undone). GitHub Packages' npm registry requires a token for every install, even for public packages: any GitHub account works, using a classic personal access token with `read:packages`.

## Release A Version

1. Bump `version` in `package.json` (each name/version pair can be published only once).
2. Verify:

   ```powershell
   npm run typecheck
   npm run build:lib
   npm run build:agent
   npm run smoke
   npm pack --dry-run
   ```

   `npm pack --dry-run` lists the files that would ship. `prepack` runs `build:lib`, so `lib/` is always rebuilt before packing or publishing.
3. Commit, tag and push:

   ```powershell
   git commit -am "release v0.2.1"
   git tag v0.2.1
   git push github main --tags
   ```

`.github/workflows/publish.yml` runs on `v*` tags. It fails if the tag does not equal `v<package.json version>`, then runs `npm ci`, typecheck, the agent build and `npm publish` with the workflow's `GITHUB_TOKEN` (`packages: write`). No personal token is needed for releases.

## Publish By Hand (fallback)

Use a classic personal access token with `write:packages` (fine-grained tokens are not supported by the npm registry on GitHub Packages). Keep it out of the repository: put it in the user-level `~/.npmrc` or an environment variable.

```ini
# ~/.npmrc
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

```powershell
$env:NODE_AUTH_TOKEN = "<classic PAT with write:packages>"
npm publish
```

`publishConfig.registry` in `package.json` already points `npm publish` at GitHub Packages, and the committed `.npmrc` only maps the `@nquangit` scope.

## Install In Another Project

1. Create a classic token with `read:packages` and add the `_authToken` line above to your user-level `~/.npmrc`.
2. In the project, map the scope and install:

   ```powershell
   Set-Content .npmrc "@nquangit:registry=https://npm.pkg.github.com"
   npm install --save-dev @nquangit/f-kit
   ```

   Only the `@nquangit` scope goes to GitHub; `frida-java-bridge`, `frida-objc-bridge` and the other dependencies still come from npmjs.org.
3. `frida-new-project <dir> --link registry` generates this `.npmrc` and a `^<version>` dependency for you.

In GitHub Actions of another repository, `GITHUB_TOKEN` can install the package only after that repository is granted read access in the package settings; otherwise use a `read:packages` token secret.

## Visibility And Access

- Package settings live at `https://github.com/users/nquangit/packages/npm/f-kit/settings`. The package is public; GitHub does not allow a public package to become private again.
- The package is linked to the repository through the `repository` field and inherits its access permissions, not its visibility.
- Deleted versions can be restored for 30 days; deleting needs `delete:packages`.

Sources: GitHub Docs, "Working with the npm registry" and "Configuring a package's access control and visibility"; npm Docs, `package.json` and `npm publish`.
