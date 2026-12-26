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
