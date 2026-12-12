# Releasing

Releases go to npmjs.com and to the GitHub Packages npm registry through `.github/workflows/publish.yml`. Full details: [docs/PUBLISHING.md](../PUBLISHING.md).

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

1. Checks out and sets up Node 24 (npm 11, needed for trusted publishing).
2. Fails unless the tag equals `v<package.json version>`.
3. `npm ci`, `npm run typecheck`, `npm run build:agent`.
4. Publishes to npmjs.com with trusted publishing: the job's OIDC identity (`id-token: write`) replaces a token, and npm attaches a provenance attestation automatically.
5. Publishes to GitHub Packages with the workflow's `GITHUB_TOKEN` (`packages: write`).

Each publish step skips a version that is already on its registry, so re-running a tag is safe.

## Visibility

- The package is public on both registries, like the repository. A public GitHub package cannot be made private again; an npm version can only be unpublished within 72 hours and under npm's unpublish policy.
- It inherits access permissions (who can publish) from the linked repository via the `repository` field.
- Package settings: `https://github.com/users/nquangit/packages/npm/f-kit/settings`.

## Publish by hand (fallback)

npmjs.com: `npm login`, then `npm publish --access public`.

GitHub Packages: use a classic PAT with `write:packages` in the user-level `~/.npmrc` (`//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}`):

```powershell
$env:NODE_AUTH_TOKEN = "<classic PAT with write:packages>"
npm publish
```

`publishConfig.registry` in `package.json` already points `npm publish` at GitHub Packages.
