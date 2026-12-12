# Publishing

`@nquangit/f-kit` is public on two npm registries, both fed from the public repository `github.com/nquangit/f-kit`:

- **npmjs.com** (primary): `npm install --save-dev @nquangit/f-kit`, no login needed. Versions released by CI carry a provenance attestation.
- **GitHub Packages** (`https://npm.pkg.github.com`, mirror): the same versions. Its npm registry requires a token for every install, even for public packages.

## Release A Version

1. Bump `version` in `package.json` (each name/version pair can be published only once per registry).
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
   git commit -am "release v0.2.2"
   git tag v0.2.2
   git push github main --tags
   ```

`.github/workflows/publish.yml` runs on `v*` tags. It fails if the tag does not equal `v<package.json version>`, then runs `npm ci`, typecheck and the agent build, and publishes:

- to npmjs.com with **trusted publishing**: npm exchanges the job's OIDC identity (`permissions: id-token: write`) for a short-lived publish credential, so no npm token is stored anywhere, and it attaches provenance automatically. This needs npm 11.5.1+ (the workflow uses Node 24) and `repository.url` in `package.json` matching the GitHub repository exactly;
- to GitHub Packages with the workflow's `GITHUB_TOKEN` (`packages: write`).

Each step skips a version that already exists on its registry, so re-running a tag is safe.

The trusted publisher is configured on npmjs.com under the package's **Settings → Trusted Publisher**: GitHub Actions, user `nquangit`, repository `f-kit`, workflow `publish.yml`, no environment. If the workflow file is renamed, update that entry (delete and re-add it; entries cannot be edited).

## Publish By Hand (fallback)

npmjs.com:

```powershell
npm login
npm publish --access public
```

`npm login` opens a browser sign-in. With two-factor authentication on, npm asks for confirmation again at publish time.

GitHub Packages needs a classic personal access token with `write:packages` (fine-grained tokens are not supported by its npm registry). Keep it out of the repository:

```powershell
$env:NODE_AUTH_TOKEN = "<classic PAT with write:packages>"
npm config set //npm.pkg.github.com/:_authToken '${NODE_AUTH_TOKEN}'
npm publish --registry https://npm.pkg.github.com
```

## Install From GitHub Packages

1. Create a classic token with `read:packages` and add `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` to your user-level `~/.npmrc`.
2. In the project:

   ```powershell
   Set-Content .npmrc "@nquangit:registry=https://npm.pkg.github.com"
   npm install --save-dev @nquangit/f-kit
   ```

   Only the `@nquangit` scope goes to GitHub; other dependencies still come from npmjs.com.

## Visibility And Access

- npm: `https://www.npmjs.com/package/@nquangit/f-kit`. Once trusted publishing works, the package settings can be switched to "Require two-factor authentication and disallow tokens", leaving CI as the only automated publisher.
- GitHub Packages: `https://github.com/users/nquangit/packages/npm/f-kit/settings`. The package is public; a public GitHub package cannot be made private again. It inherits access permissions from the repository through the `repository` field.

Sources: npm Docs, "Trusted publishing for npm packages" and "Generating provenance statements"; GitHub Docs, "Working with the npm registry" and "Configuring a package's access control and visibility".
