# Completing plugin changes

For every user-facing plugin fix or feature, publish and verify the affected npm package in the same session unless the user explicitly asks to hold the release. A merged PR, green CI, or a working local Desktop plugin alone is not delivery. Skip releases for changes limited to docs, tests, or repo tooling.

1. Read the npm `name` from `packages/<dir>/package.json`. Check the public registry and existing Git tags, then bump the affected package to an unused semver version. Match its workspace version in `bun.lock` explicitly; `bun install --lockfile-only` can leave the old version in place.
2. Run `bun install --frozen-lockfile` and `bun run check` from the repo root. Include the version, lockfile and updated tracked `dist/` bundles in the change. Review the diff, merge, and confirm CI passed on `main`.
3. Update the local checkout and verify the local plugin. Tag the verified `main` commit as `<dir>@<version>` using the **directory name**, then push that tag to `origin`. Follow `.github/workflows/release.yml` through successful publication with provenance. Never move a published tag.
4. Verify `npm view <name>@latest version gitHead --registry=https://registry.npmjs.org --prefer-online` matches the intended version and tagged commit. In a temporary directory, fetch the public tarball with `npm pack <name>@latest --ignore-scripts --registry=https://registry.npmjs.org --prefer-online` and check that the expected built entrypoints are included.
5. Report the verified version with its npm link. If publication or verification fails, resolve it or report the exact blocker and next action. Check registry state before retrying a failed workflow.
