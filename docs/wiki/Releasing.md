# Releasing

Releases go to the GitHub Packages npm registry (`https://npm.pkg.github.com`) through `.github/workflows/publish.yml`. Full details: [docs/PUBLISHING.md](../PUBLISHING.md).

## Flow

1. Bump `version` in `package.json`. Each name/version pair can be published only once, so a failed or wrong release needs a new version.
2. Verify locally:

   ```powershell
   npm run typecheck
   npm run build:lib
   npm run build:agent
   npm run smoke
   npm pack --dry-run
   ```

   `npm pack --dry-run` lists what would ship (`lib`, `src`, `agent`, `bin`, `scripts`, `examples`, `docs`, `README.md`, per the `files` field). The `prepack` script runs `build:lib`, so `lib/` is always rebuilt before packing or publishing.
3. Commit, tag, push:

   ```powershell
   git commit -am "release v0.2.1"
   git tag v0.2.1
   git push github main --tags
   ```

## What the workflow does

Triggered by any pushed `v*` tag:

1. Checks out, sets up Node 22 with registry `https://npm.pkg.github.com` and scope `@nquangit`.
2. Fails unless the tag equals `v<package.json version>`.
3. `npm ci`, `npm run typecheck`, `npm run build:agent`.
4. `npm publish` (prepack builds `lib/`) with `NODE_AUTH_TOKEN` set to the workflow's `GITHUB_TOKEN` (`packages: write`). No personal token is needed.

## Visibility

- The package is private. A first publish to GitHub Packages defaults to private, and it inherits access permissions from the linked repository (via the `repository` field), not its visibility.
- Making a package public is **irreversible**. Leave visibility alone unless that is intended.
- Package settings: `https://github.com/users/nquangit/packages/npm/package/f-kit`.

## Publish by hand (fallback)

Use a classic PAT with `write:packages` in the user-level `~/.npmrc` (`//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}`):

```powershell
$env:NODE_AUTH_TOKEN = "<classic PAT with write:packages>"
npm publish
```

`publishConfig.registry` in `package.json` already points `npm publish` at GitHub Packages.
