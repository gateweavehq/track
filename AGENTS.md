# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository. It is the single source
of truth for how the project is built; `CLAUDE.md` and other tool-specific files only add to it.

## The project

Gateweave Track is an open-source, realtime issue tracker that runs entirely on Cloudflare. It is
the first product of [Gateweave](https://gateweave.com). Each workspace lives in its own Durable
Object; browsers keep a local replica in IndexedDB and sync over WebSockets. Everything ships as one
Worker.

Read [docs/architecture.md](docs/architecture.md) before changing sync, auth or storage, and
[docs/roadmap.md](docs/roadmap.md) for where the project is going.

## Repository map

Read the [repository map](docs/agent-workflows.md#repository-map) when locating a component.

Wrangler commands that use the build output (`deploy`, `versions upload`, `preview`) must run
from the repository root, where the build leaves its pointer next to `wrangler.jsonc`. Use
`bun run wrangler …`, which does that.

## Commands

Requirements: Node.js 26 (see `.node-version`; 22+ works) and Bun 1.5 ([docs/bun.md](docs/bun.md)). Run from the repository
root unless noted.

Use the [commands reference](docs/agent-workflows.md#commands) for setup and repository checks.

Gateweave's public demo is the `demo` environment in `wrangler.jsonc`: `bun run --cwd
apps/web deploy:demo` and `db:migrate:demo` mirror the staging scripts, and a
release runs them after production. Its code
(`apps/web/src/server/demo/`) must stay inert unless `TRACK_DEMO` is `"1"`; see
`docs/architecture.md`. The sample data for `bun run dev:seed` and the demo lives there too.

Scope a command to one package with `bun run --cwd <folder> <script>`, for example
`bun run --cwd packages/sync-client test`. Run `bun run verify` before you consider a change
done.

## Invariants

These are load-bearing. Breaking one breaks users' data or security, usually silently.

1. **The server is authoritative.** Clients predict; the Durable Object decides. Never let a
   client-supplied value bypass validation in `packages/sync-server/src/mutations.ts`.
2. **A mutation exists in three places**: its schema in `packages/protocol/src/mutations.ts`, its
   handler in `packages/sync-server/src/mutations.ts`, and its prediction in
   `packages/sync-client/src/optimistic.ts`. Change all three together, with tests. Follow
   `.claude/skills/add-mutation/SKILL.md`.
3. **The protocol is a contract.** Any breaking change to a message or entity shape bumps
   `PROTOCOL_VERSION` in `packages/protocol/src/messages.ts`. That discards client caches, while
   unsent mutations and their original ids survive protocol and storage upgrades. The server
   validates them on resend; a stored row the client cannot parse is reported to the person.
4. **Versions are gapless and mutations are idempotent.** Every op gets the next workspace
   version; a mutation id applies once. Keep both properties when touching `log.ts` or
   `applyMutation`.
5. **Durable Object handlers stay synchronous.** Mutations run inside
   `ctx.storage.transactionSync` with Drizzle's sync API (`.get()`, `.all()`, `.run()`). Never
   `await` in the middle of a write.
6. **The Durable Object has no public route.** Before changing a gateway, connection, backup,
   move, or other object entry point, read and preserve all of the
   [gateway invariants](docs/agent-workflows.md#gateway-invariants). Only those entry points reach
   the object. Member paths check D1 membership. Each non-member path follows its own admission
   rule, checked by the gateway or the object as listed there.
   The events gateway (`POST /api/events`) checks the bearer key hash in D1 and the active source
   in its workspace object, which also refuses a revoked key. It reads no cookies. The admin
   settings gateway seals the source so a key made during removal cannot write, deletes its D1
   keys, then removes its signals and source through the object. Issues stay in the workspace.
   Non-members get the same not-found response as a missing workspace. `MEMBER_HEADER` carries
   only the member id because Workers Logs records it. Only a gateway sets `member`.
7. **Server code never reaches the browser bundle.** In server functions, import server modules
   dynamically inside the handler, as `apps/web/src/lib/session.ts` does.
8. **Migrations are append-only.** Generate them with Drizzle Kit and commit them. Never edit a
   migration that has been merged. When another branch's migration lands first, regenerate
   yours after it rather than renaming it. Follow `.claude/skills/schema-change/SKILL.md`.
9. **Secrets stay local.** Never commit `.dev.vars` or print its contents.
10. **Admin rights are granted, never assumed.** `agent` is a role as well as `member`, so what
    only owners and admins may do is decided with `isAdminRole` from `packages/protocol`, never
    by comparing a role with `member`.
11. **A statement's text holds no value.** Everything that asks D1 goes through `createDb`, which
    logs a failed statement's text and throws an error without it ("When a query of D1 fails" in
    `docs/architecture.md`). So values are bound: no `sql.raw` with anything but the code's own
    words. Never read a database error's message to decide an answer, and never show or log
    Drizzle's own error. A trigger that refuses with new words is added to `REFUSALS` in
    `apps/web/src/server/db/query-failure.ts`.

## Code shared with other products

Agents, Guard, Mail and ID copy UI primitives and a few helpers from this repository, and each
records the fingerprint of the source. `shared-parts.json` lists the part folder here and what
Track itself copies: a new file in `apps/web/src/components/ui` is listed, under `own` when it
starts here, and `bun run check` fails on a copy changed here without a reason under `differs`.
`node scripts/shared-parts.mjs --update` brings a copy's newest version from its source.

## Code style

- TypeScript is strict, with `noUncheckedIndexedAccess`. Avoid `any` and non-null assertions.
- Biome formats: tabs, 100 columns, double quotes. Don't hand-format; run `bun run format`.
- Oxlint lints JavaScript and TypeScript, with type-aware rules (`bun run lint`, `.oxlintrc.json`).
  `bun run lint` writes the Worker types first (`wrangler types`): the type-aware rules need them,
  and they are generated, not committed.
  Biome still lints CSS and JSON, plus the few rules Oxlint does not have, listed in the first
  override of `biome.json`. Suppress a finding with `// oxlint-disable-next-line <rule> -- <why>`.
- Validate untrusted input at the boundary with zod. Inside, trust the types.
- Prefer `#private` fields, named exports and small modules. Default exports only where a
  framework requires them.
- Comments explain why, not what. Match the tone and density of the file you are editing.
- Generated files are not edited by hand: `routeTree.gen.ts`, `worker-configuration.d.ts`,
  `apps/web/src/server/db/auth-schema.ts` (`bun run --cwd apps/web auth:schema`), and
  everything under `drizzle/` and `migrations/` except the hand-written `migrations.d.ts` and
  custom migrations (`drizzle-kit generate --custom`, such as `0003_issue_search.sql`).
- Dependencies are pinned to exact versions. Shared ones go in the `catalog:` under
  `workspaces` in the root `package.json`. `drizzle-orm` stays on 0.45 while 1.0 is a release candidate.
  Moving later is its own change: Wrangler reads 1.0's folder per migration through
  `migrations_pattern`, but the names each D1 has recorded and the tests' migration loader would
  have to follow.
- UI code copied into the repository (components, blocks, hooks) must come from an MIT or
  Apache-2.0 source, such as shadcn/ui, Magic UI or SmoothUI. Note the source and keep its
  copyright notice in a comment at the top of the file. Paid or restricted kits (Aceternity UI,
  shadcn.io blocks, shadcnstudio Pro) cannot ship in an AGPL repository.

## Testing

- Test behavior through public APIs, not internals.
- `packages/sync-server` tests run inside workerd (`@cloudflare/vitest-plugin`) against a real
  Durable Object over real WebSockets.
- `packages/sync-client` tests run in Node against the same Durable Object, hosted by Wrangler's
  local runtime behind a stand-in gateway (`test/worker`). Network, IndexedDB and tabs are real
  or close to it; see `test/harness.ts`.
- `apps/web` has unit tests in `src/` and Worker tests in `test/`. The Worker tests build the app
  and run it in workerd through Miniflare, with every outbound request failing as a deployed
  Worker's request to its own hostname does; see `test/track-worker.ts`.
- On trial until a week of CI agrees (AGT-391): `packages/protocol` and the `unit` tests of `apps/web`
  also run under `bun test` (`bun run test:bun`, in CI after `Test`). `scripts/bun-test.mjs` lists those
  files, and `scripts/test-files.test.mjs` fails when a test file runs under neither Bun nor the Workers
  runtime. Under Bun every file shares one process, so a `vi.mock` must not reach another file; run
  `bun run test:bun --reverse` after adding one.
- `apps/web/e2e` has browser tests: Playwright drives Chromium against the production build
  (`vite preview`, port 4711, its own empty local database), because the service worker exists
  only there. They cover what the other suites cannot: sign-up, realtime across tabs and people,
  and working offline. `bun run test:e2e` builds (`e2e/build.mjs`, which pins `BETTER_AUTH_URL` so
  `/mcp` is on for tests that play an agent) and runs them; the first time, run
  `bun run --cwd apps/web playwright install chromium`. They are not part of
  `bun run verify`; CI runs them as the `e2e` job. Every test signs up its own user and workspace.
  Go offline with `network.goOffline()` (`e2e/network.ts`), which also closes open sockets.
  `e2e/provider.mjs` stands in for an OpenID Connect provider, on the app's port plus 40.
  To run them in two checkouts at once, give each its own port with `TRACK_E2E_PORT` (4712 to
  4719), set for the build and for Playwright alike.
- `apps/web/perf` holds the performance budgets. Playwright (its own config, the same server on
  port 4711) fills a workspace with 2,000 issues, then times a reload from the local copy (the
  app's `track:issue-list-shown` mark) and an edit reaching a second browser, five runs each.
  `bun run test:perf` fails when a median goes over its budget in `perf/budgets.ts`, and writes the
  numbers to the job summary. In CI the local server keeps its state in memory (`TRACK_E2E_STATE_DIR`), since the
  runner's disk stalls and production's storage is not that disk. CI runs it as the `perf` job; it is not part of `bun run verify`.
  Each open is also split by the app's marks into server checks, reading the local copy and
  drawing the list (`server+load+render`), so a slow run names the part that stalled.
  Never loosen a budget to pass; find what got slower. `perf/machine-probe.mjs` runs beside the
  browsers and notes when the machine itself stalled, and each number says so, which tells a busy
  machine from a slower app.
- `apps/web/smoke` holds the smoke tests, for a live deployment rather than a local build:
  `TRACK_SMOKE_URL=https://track.example.com bun run test:smoke`. They load the sign-in page and
  install the service worker, and check that accounts are looked up and that the sync gateway and
  `/mcp` turn away strangers. On the demo, they also open a sandbox and edit it live in two tabs.
  They sign in to nothing and change nothing outside the demo. Gateweave Cloud's deploys run them
  after staging, production and the demo; a failure on production stops the demo's deploy.
- Every bug fix gets a test that fails without the fix. Never weaken or skip a test to make a
  change pass.

## Git and pull requests

- `main` is protected: changes land through pull requests with a green `check`, squash or rebase
  merged. Branch from `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), with a
  scope when it helps: `fix(sync-server): reject updates to deleted issues`. Explain why in the
  body.
- Commits, pull requests, comments and release notes carry no AI attribution: no
  `Co-authored-by` trailer naming an AI, no "Generated with" line and no session link. If your
  tool adds them, take them out before you push, and out of the message of a squash merge,
  which GitHub fills from the commits. History already merged stays as it is.
- Fill in the pull request template. A CLA bot asks first-time contributors to sign once.
- Follow `.claude/skills/open-pull-request/SKILL.md` for the full flow.
- Pull requests leave `CHANGELOG.md` alone, so parallel branches do not conflict there. A
  maintainer adds each version's entry when releasing: merge it to `main`, then publish a GitHub
  release of that commit with the same notes. Publishing deploys Gateweave Cloud's production,
  then the public demo.
- A `CHANGELOG.md` entry for an outside pull request — not from the owner, not from a bot — ends
  with `thanks @login`, unless the contributor asked not to be thanked on the pull request.

## Playbooks

Each folder in `.claude/skills/` holds a `SKILL.md` for a recurring task. They are plain Markdown,
so any agent can follow them:

| Skill               | Use it to                                                        |
| ------------------- | ---------------------------------------------------------------- |
| `add-mutation`      | Add or change a sync mutation across protocol, server and client |
| `schema-change`     | Change a D1 or Durable Object schema with a migration            |
| `run-locally`       | Start the app and check a change in a real browser               |
| `open-pull-request` | Take a change from a branch to a merged-ready pull request       |
