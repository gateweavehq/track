# Track agent reference

## Repository map

| Path                   | What lives there                                                          |
| ---------------------- | ------------------------------------------------------------------------- |
| `apps/web`             | The Worker: TanStack Start UI, Better Auth, sync and MCP gateways, D1     |
| `packages/protocol`    | Wire contract: entities, mutation schemas (zod), messages. No server code |
| `packages/sync-server` | `WorkspaceDO`: SQLite storage, mutation handlers, oplog, realtime fan-out |
| `packages/sync-client` | Browser replica: IndexedDB, optimistic mutations, tab leader election     |
| `docs/`                | Architecture, roadmap, self-hosting and ecosystem notes                   |
| `scripts/`             | Repository tooling (`doctor`, `check-migrations`, `update-copy`)          |
| `.claude/skills/`      | Step-by-step playbooks for recurring tasks (plain Markdown, any agent)    |
| `wrangler.jsonc`       | The Worker's config, at the root because the Deploy button reads it there |

## Commands

| Command              | Purpose                                                                               |
| -------------------- | ------------------------------------------------------------------------------------- |
| `bun install`        | Install dependencies                                                                  |
| `bun run doctor`     | Check the local toolchain and setup, with fixes for anything missing                  |
| `bun run dev:setup`  | One-time: create `.dev.vars` and migrate the local D1 database                        |
| `bun run dev`        | Run the app on http://localhost:4710 (Workers, D1 and Durable Objects local)          |
| `bun run dev:seed`   | Fill the running app with sample people, teams and issues (`--help`)                  |
| `bun run check`      | Oxlint, Biome lint and format, and the migrations check (`bun run format` fixes most) |
| `bun run typecheck`  | Type-check every package (regenerates Wrangler and route types first)                 |
| `bun run test`       | Run package and repository script tests                                               |
| `bun run test:e2e`   | Build, then run the browser tests (Playwright, Chromium) on port 4711                 |
| `bun run test:perf`  | Build, then time a cached open and edit propagation against the budgets               |
| `bun run test:smoke` | Check a live deployment from outside (`TRACK_SMOKE_URL=https://…`)                    |
| `bun run build`      | Production build                                                                      |
| `bun run verify`     | Check, typecheck, test, build. Run e2e and perf separately.                           |
| `bun run deploy`     | Build, apply D1 migrations, deploy (see `docs/self-hosting.md`)                       |
| `bun run wrangler`   | The pinned Wrangler, run from the repository root                                     |

## Gateway invariants

6. **The Durable Object has no public route.** Only the gateways reach it. The browser gateway
   (`apps/web/src/server/sync.ts`) checks Origin and session first, then D1 membership before
   reaching the object. The member MCP path (`apps/web/src/server/mcp/index.ts`) checks an OAuth
   token or an agent member's key first, then D1 membership before reaching the object. It reads
   no cookies. The other entrypoints follow the admission rules below.
   GitHub's deliveries (`apps/web/src/server/github.ts`) carry no member:
   the object checks their signature against the connection's secret before reading them.
   The events gateway (`apps/web/src/server/events.ts`, `POST /api/events`) admits a source by its
   bearer key hash in D1 and its active source row in the workspace object, which also refuses a
   key revoked since the lookup. It reads no cookies.
   The Flows pilot (`/api/flows-pilot/ingest`) is restricted to the exact Track staging
   origin. It resolves a scoped source key and a fixed workspace, issue and producer role
   before reaching the object. The same transactional source checks apply and the object
   checks the issue is eligible in the source's team. Its private `/timeline` read follows
   the Flows review's same-origin session and D1 membership checks and rechecks the member
   and issue in the object.
   The intake-keys gateway (`apps/web/src/server/intake-keys.ts`, `POST /api/intake/keys`) admits
   an owner or admin's session from Track's own origin, checked against D1 membership, and the
   object checks the member's current role again before reading a team's keys. The answer is
   `no-store`, and the keys stay out of every log and audit record.
   The approval receipt JWKS gateway (`GET /api/approval-receipts/jwks`) publishes
   configured public keys only on the exact HTTPS issuer origin. It reads no
   cookies, database or workspace state.
   The work-run gateway (`apps/web/src/server/work-runs.ts`, `POST /api/work-runs/…`) admits an
   owner or admin's session from Track's own origin to register, read or reconcile an
   assignment's work, and a current agent member's key to find, claim and report it. A claim
   must come from the executor the registration names, the local runner or a cloud run. A
   report also carries the token its claim handed over, whose hash the object keeps, and cannot
   change the attempt's issue, workspace or repository. A source key cannot report a scoped
   attempt.
   The admin settings gateway seals the source so a key made during removal cannot write, deletes
   its D1 keys, then removes its signals and source through the object. Issues stay in the workspace.
   An owner or admin can also approve a source at `/connect/source`. Allow records its ids and
   deadline in a pending row. The object refuses a late create on its clock, and the key insert
   checks the deadline on the Worker's clock. Each subsequent D1 write, including key insert or
   delete, compares the exact pending or claimed row value in the statement. Every claim has a
   fresh nonce. Sweeps start after the deadline and retain a missing pending source's row for
   another hour for clock skew. Source undo expires at `undoUntil` after three days. It first
   records a durable claim. A live claim answers a repeat undo with success, and either another
   undo or the daily sweep can resume an expired one.
   In `connect.ts`, failed Allow, take-back and undo first seal through the gateway-only
   `removeConnectedSource`, which checks last-heard time, signals, usage and last-refused time
   even on a retry of its own marker. The seal names the key and the holder's nonce. Only that
   holder can finish or release it. Competing claims wait for the next sweep. After two minutes
   on the object's clock, it restores the previous paused setting. Settings removal can take over.
   During either seal the gateway answers 503 with `Retry-After: 60` (“try again”). Only a
   holder of the source's own key reaches that answer, so it reveals nothing to other callers. Then the gateway reads D1's keys. Pending permits
   zero keys or just the approval key. Ready and undo require exactly that key. A mismatch calls
   `releaseConnectedSource` by marker to restore the previous paused setting. Only `connect.ts`
   calls that gateway method. A missing source permits deleting only the named key.
   The unsubscribe link in an inbox email (`apps/web/src/server/unsubscribe.ts`) carries no
   session either: its token, signed with `BETTER_AUTH_SECRET`, names the member, and it can only
   turn their email off. A team's public request form (`apps/web/src/server/intake-form.ts`) and
   its intake email address (`apps/web/src/server/intake-email.ts`) carry no member either: the
   channel's key, which the object makes, admits them after a rate limit, and the form after
   Turnstile as well (Turnstile alone is no gate: it can be solved without a browser). A key no
   team has gets the same 404 or refusal as a missing workspace, and they can only file a request
   into that team's intake. Another server's request to connect an agent has three entries, all
   in `apps/web/src/server/connect.ts`: the page `/connect/agent` and its server functions admit
   only a session whose person D1 says is an owner or admin of the workspace chosen, from Track's
   own origin, and make an agent member and a webhook both or neither; `POST
   /api/connect/exchange` carries no session and honours no cookies: a one-time code (32 random
   bytes, a minute, used once, which the delete of its `verification` row decides) with the
   verifier whose hash the request began with admits it, and it hands over only what that
   approval made; `POST /api/connect/undo` carries no session either: a token signed with
   `BETTER_AUTH_SECRET` under its own purpose names one workspace, agent and webhook and removes
   only those, through the object's gateway-only `removeConnectedWebhooksOf(agentId)`, which
   names no member and which only `connect.ts` calls: its rollback after an approval fails,
   that undo after checking the token, and the take-back of a code that is refused or never
   traded (a refused exchange marks the row spent and claims it, and the sweep of expired rows on an
   approval and in the Worker's daily run claims each due row. Cleanup acts on the claimed ids
   before deleting the row. Claims expire after ten minutes and a claimed or spent code cannot open). Both POST routes are counted per client address. A backup Worker, such as Gateweave Backup's, reaches the objects only through
   the named `Backup` entrypoint (`apps/web/src/server/backup.ts`), which has no route: a service
   binding from a Worker in the same account is its access. It lists workspaces in D1 and sends
   only reads, which the object checks and always rolls back (`packages/sync-server/src/backup.ts`).
   The Worker's daily run moves a workspace into the deployment's jurisdiction and deletes sealed
   old copies through the objects' `move…` methods (`apps/web/src/server/move.ts`); nothing else
   calls them.
   The file gateway (`apps/web/src/server/files.ts`, `/api/files/…`) reaches the object only for
   quota accounting, through `reserveFileStorage` and `releaseFileStorage` in
   `apps/web/src/server/file-quota.ts`. Its session path first checks the session, the Origin of a
   write and membership in D1. Its upload-token path reads no cookies: the signed one-file address
   must name this file, the member must still belong, and the agent key or OAuth consent it was
   made under must still be live.
   Non-members get the same 404 or "not found" as a missing workspace. The verified member
   travels in `MEMBER_HEADER`, as an id only since Workers Logs records it, or as the `member`
   argument of `mutate`, which only a gateway sets.

## Public demo

Gateweave's public demo is the `demo` environment in `wrangler.jsonc`: `bun run --cwd
apps/web deploy:demo` and `db:migrate:demo` mirror the staging scripts, and a
release runs them after production. Its code
(`apps/web/src/server/demo/`) must stay inert unless `TRACK_DEMO` is `"1"`; see
`docs/architecture.md`. The sample data for `bun run dev:seed` and the demo lives there too.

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
   [gateway invariants](#gateway-invariants). Only those entry points reach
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
- On trial until a week of CI agrees: `packages/protocol` and the `unit` tests of `apps/web`
  also run under `bun test` (`bun run test:bun`, in CI after `Test`). `scripts/bun-test.mjs` lists those
  files, and `scripts/test-files.test.mjs` fails when a test file runs under neither Bun nor the Workers
  runtime. Under Bun every file shares one process, so a `vi.mock` must not reach another file; run
  `bun run test:bun --reverse` after adding one.
- `apps/web/e2e` has browser tests: Playwright drives Chromium against the production build,
  because the service worker exists only there. They cover what the other suites cannot: sign-up,
  realtime across tabs and people, and working offline. `bun run test:e2e` builds
  (`e2e/build.mjs`) and runs them; the first time, run
  `bun run --cwd apps/web playwright install chromium`. They are not part of
  `bun run verify`; CI runs them as the `e2e` job. Every test signs up its own user and workspace.
  Go offline with `network.goOffline()` (`e2e/network.ts`), which also closes open sockets.
  `e2e/provider.mjs` stands in for an OpenID Connect provider, on the first server's port plus
  40, for all of them. Every worker has a server and an empty local database of its own, on ports
  4711, 4811 and so on (`e2e/own-servers.ts`), as many as the machine has cores and memory for, at
  most eight; `TRACK_E2E_WORKERS` sets another number, and `--workers` can only lower it.
  To run them in two checkouts at once, give each its own port with `TRACK_E2E_PORT` (4712 to
  4719).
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
