# AGENTS.md

Gateweave Track is an open-source, realtime issue tracker that runs as one Cloudflare Worker: each
workspace has its own Durable Object, and browsers keep a replica in IndexedDB synced over
WebSockets. Read [docs/architecture.md](docs/architecture.md) before changing sync, auth or storage.

More in [docs/agent-workflows.md](docs/agent-workflows.md): the
[repository map](docs/agent-workflows.md#repository-map), [code style](docs/agent-workflows.md#code-style),
[testing](docs/agent-workflows.md#testing) and the [invariants in full](docs/agent-workflows.md#invariants).
Plans are in [docs/roadmap.md](docs/roadmap.md).

## Commands

Node.js 26 (`.node-version`; 22+ works) and Bun 1.5 ([docs/bun.md](docs/bun.md)), from the root.
All commands: [commands reference](docs/agent-workflows.md#commands).

```sh
bun install && bun run dev:setup   # once
bun run dev                        # http://localhost:4710; `bun run dev:seed` adds sample data
bun run format                     # fixes most lint and format findings
bun run check                      # lint, format, migrations and shared parts
bun run typecheck
bun run test                       # one package: bun run --cwd packages/sync-client test
bun run verify                     # check, typecheck, test, build
bun run test:e2e                   # browser tests; not in verify, CI runs them
bun run test:perf                  # performance budgets; not in verify, CI runs them
```

Use `bun run wrangler …` for Wrangler: commands that use the build output must run from the root.

## Change, release, go back

- `main` is protected: a pull request with a green `check`, squash or rebase merged. Branch from
  `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`, and fill in the pull request template.
- A green build of `main` deploys to staging.
- A maintainer releases: merges the version's `CHANGELOG.md` entry, then publishes a GitHub release
  of that commit. That deploys production, then the demo. Other pull requests leave the changelog alone.
- To go back, revert on `main` and release again. Applied migrations stay, and releases from before
  secrets were sealed cannot read sealed rows ([docs/self-hosting.md](docs/self-hosting.md)).

## What waits for the owner

- Publishing a release: it changes production and the public demo.
- Signing the CLA, voting and moderating: agents never do them.
- Large features and sync protocol changes start with an issue.

## Traps

- The Durable Object decides, clients only predict: validate in `packages/sync-server/src/mutations.ts`.
- A mutation lives in protocol, server and client prediction: change all three, or the replica drifts.
- A breaking message or entity shape bumps `PROTOCOL_VERSION`, or clients keep a stale cache.
  `bun run check` compares the shapes with `packages/protocol/shape.json` and says when one
  changed without a bump; after the bump, `node scripts/check-migrations.mjs --write-shape`.
- Every op gets the next version and a mutation id applies once: keep both, or replicas diverge.
- Durable Object writes stay synchronous in `transactionSync`: an `await` splits the write.
- The Durable Object has no public route. Before touching an entry point, read the
  [gateway invariants](docs/agent-workflows.md#gateway-invariants).
- The events gateway (`POST /api/events`) checks the bearer key hash in D1 and the active source in
  its workspace object, so a revoked key stops. The admin settings gateway seals the source so a key
  made during removal cannot write, deletes its D1 keys, then removes its signals and source.
- Server functions import server modules inside the handler, or server code reaches the browser.
- Never edit a merged migration: databases already ran it.
- Never commit or print `.dev.vars`: it holds secrets.
- Decide admin rights with `isAdminRole`: `agent` is a role too, so "not `member`" grants too much.
- Bind SQL values and never show, log or branch on database error text: it can carry data.
- Other Gateweave products copy `apps/web/src/components/ui`: list a new file in `shared-parts.json`,
  or `bun run check` fails ([shared code](docs/agent-workflows.md#code-shared-with-other-products)).
- Never loosen a performance budget to pass: find what got slower.

## How we build

- Commits, pull requests and comments carry no AI attribution: no `Co-authored-by` trailer naming an AI and no "Generated with" line.
- No session links either, also in release notes and squash messages.
- Conventional Commits, with the reason in the body.
- Every bug fix has a test that fails without it. Never weaken or skip a test.
- Run `bun run verify` before calling a change done, and report failures as they are.
- Check a UI change in a browser. Look up current library APIs: the stack moves fast.
- Recurring tasks have playbooks in `.claude/skills/`: `add-mutation`, `schema-change`,
  `run-locally`, `open-pull-request`.
