# Working with Bun

Bun 1.5 installs Track's packages and runs its scripts. Node.js stays on PATH, because the scripts
themselves run on it: Vite, Vitest, Wrangler, Playwright and the files in `scripts/`. The deployed
Worker runs in workerd. Wrangler does not support Bun's runtime: under it, `wrangler dev` can't pass
requests on to the Worker. So don't add `--bun` to a script.

```sh
bun install --frozen-lockfile
bun run verify
```

Use `bun run <script>`, with `run`. `bun build`, `bun test` and `bun check` without it are commands
of Bun's own, and `bun test` would run Track's Vitest suites without their setup.

A command for one package names its folder: `bun run --cwd packages/sync-server test`.

## Changing dependencies

- Pin exact versions. A version shared by several packages goes in `workspaces.catalog` in the root
  `package.json`, and packages refer to it as `catalog:`.
- `bunfig.toml` refuses a version younger than 3 days: a poisoned release is usually found within
  hours to a few days. A fix for a known security hole does not wait: Dependabot proposes it at once,
  but Bun still refuses it. Add the package's name to `minimumReleaseAgeExcludes` in the same pull
  request, with the GHSA or CVE id in a comment, and take it out once that version is 3 days old.
- **Bun applies that rule when it resolves a version, not when it installs from `bun.lock`.** A
  frozen install, in CI too, accepts a younger version that the lock already holds. Look at the
  newly locked versions when you review a pull request.
- The trusted toolchain (TypeScript, Wrangler, miniflare, workerd, the Vitest plugin and Vitest)
  may take its latest release: `minimumReleaseAgeExcludes` in `bunfig.toml`. Bun matches those
  names exactly and has no patterns, so each tool's platform binaries and lockstep packages are
  listed one by one. When a tool brings a new package of its own, add it there, or the bump is
  refused until that package is 3 days old.
- Only the packages in `trustedDependencies` (esbuild and workerd) may run install scripts. sharp is
  no longer listed: 0.35.5 has no install script and takes its binary from an optional package.
- `scripts/install-policy.test.mjs` checks these rules against a loopback registry, that the
  toolchain's locked binaries are all exempt, and that `bun.lock` keeps the fields that choose the
  right Linux binary. Dependabot's updates drop those fields. When that test fails on one, start a
  branch from the latest `main` and run `bun run repair:lock <number>` with the pull request's
  number. It takes over the changes to `package.json` files, makes the lock again from `main`'s, and
  stops at a version or hash that neither the pull request nor `main` has. Open the result as a pull
  request of its own and close Dependabot's.
- `scripts/test-files.test.mjs` fails when a test file falls outside its runner's pattern or a
  `node:test` file is not named in a `test` script, instead of letting it drop out of every run.

`bun run audit:dependencies` reads what the npm registry reports for `bun.lock`. A critical finding
always fails. So does a high one: Bun's report leaves out the paths that an exception in
`scripts/dependency-audit-policy.json` has to match, so a high finding is fixed, not accepted.

## Overrides

`overrides` in `package.json` keep dependencies of dependencies on patched versions:

| Package       | Kept at | Why                                                                                                                                                                                                     |
| ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `undici` 7    | 7.30.1  | High advisories below it (GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx and others). It only comes in through miniflare, for local dev and tests.                                       |
| `esbuild`     | 0.25.12 | Up to 0.24.2 any website can read a running esbuild dev server (GHSA-67mh-4wv8-2f99). drizzle-kit brings 0.18.20 through `@esbuild-kit/core-utils`, which only transforms and never starts that server. |
| `cross-spawn` | 7.1.1   | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f.                                                                                                                                          |
| `ws` 8        | 8.23.4  | GHSA-37g9-w4hg-h9qr, GHSA-rx28-c24h-x234.                                                                                                                                                               |
| `js-yaml` 4   | 4.3.3   | GHSA-2xrw-5p2q-h55j.                                                                                                                                                                                    |
| `semver` 6    | 6.3.2   | Babel pins an affected patch. GHSA-rfgr-cjwv-66j6.                                                                                                                                                      |
| `semver` 7    | 7.8.6   | sharp pins an affected patch. GHSA-rfgr-cjwv-66j6.                                                                                                                                                      |

## Copies made with the Deploy button

A copy made before this change installs with pnpm. When it takes this change, `pnpm-lock.yaml` is
gone, and a build command that starts with `pnpm` stops with `Unsupported package manager
specification (bun@1.5.0)`. So set `npm run build` and `npm run deploy` under Settings › Build
before the update. See [Updating](self-hosting.md#updating).

## Reverting the move

Revert the move's commit, then use a clean checkout with its restored `pnpm-lock.yaml`,
`pnpm-workspace.yaml` and CI commands, and run the audit before you deploy. No D1 table, binding or
deployed Worker changes with this move.
