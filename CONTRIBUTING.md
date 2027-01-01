# Contributing to Gateweave Track

Thanks for helping out! This guide covers how to get a working setup and what we look for in a
pull request. Everyone taking part is expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Where to start

Issues labelled [good first issue](https://github.com/gateweavehq/track/labels/good%20first%20issue)
are small, and each says where to look and when it's done. Claim an issue before you start, so
nobody does it twice. On an issue labelled
[`together`](https://github.com/gateweavehq/track/labels/together), post this as a comment on the
issue, with the command alone on the first line.

```text
/claim
```

Once the bot confirms the claim, link your pull request by putting `Closes #123` in its
description with the actual issue number. To give the issue back, comment `/release` on the issue.
On any other issue, say that you're taking it. Ask in the issue if you get stuck.
If you have something else in mind, open an issue first for anything large.
[See the open ones](https://github.com/gateweavehq/track/issues?q=is%3Aopen+label%3A%22good+first+issue%22).

## Setup

```sh
bun install
bun run dev:setup
bun run doctor # runs this repository's checks for Node, Bun and the local setup
bun run dev
bun run dev:seed    # in a second terminal: sample people, teams and issues to work with
```

The app runs on http://localhost:4710.

The browser tests (`bun run test:e2e`) are not part of `bun run verify`; the first time, run
`bun run --cwd apps/web playwright install chromium`.

See the [README](README.md) for details and [docs/architecture.md](docs/architecture.md) for how
the system fits together. Read the architecture doc before changing anything in
`packages/protocol`, `packages/sync-server` or `packages/sync-client`.

## Contributor License Agreement

Gateweave Track is open source under the AGPL-3.0. The maintainer also offers it under other terms,
such as a hosted service and commercial licenses, and these help fund the project. So that every
contribution can be part of both, contributors sign the [CLA](CLA.md) once, and it covers every
Gateweave project. You keep the copyright to your work.

A bot asks you to sign on your first pull request. To sign, reply with the sentence it gives you.

## Before you open a pull request

```sh
bun run verify      # Biome and Oxlint, typecheck, tests and a production build
# CI also runs: bun run audit:dependencies, test:bun, test:e2e (browser tests), test:perf (budgets),
# the migration check against the base branch, and verify on Windows
```

`bun run format` fixes most Biome findings. While iterating, scope a command to one package, for
example `bun run --cwd packages/sync-client test`.

Fill in the pull request template: it asks how you tested the change and whether it needs a
protocol bump or a migration. You don't need to edit `CHANGELOG.md`; it is written when a
version is released.

### Running the tests on Windows

Run `bun run verify` from Git Bash so tests that start Bash use Git for Windows.
If many Worker tests fail at once with `internal error` or `Worker readiness snapshot failed: 500`,
check the length of the temporary directory path. Miniflare creates a database several folders
below it. Use a short, writable folder for this run. For example, in Git Bash:

```sh
temp_dir="$(mktemp -d "$HOME/track-XXXXXX")" || exit 1
TEMP="$(cygpath -w "$temp_dir")" TMP="$(cygpath -w "$temp_dir")" bun run verify
```

These settings apply only to that command. The Windows job uses the runner's temporary folder.

### Intermittent test failures on Windows

These are previous reports to compare against if a test fails on Windows. Run the matching
command from the repository root to check the file in isolation.

- The oversized GitHub delivery from [issue #384](https://github.com/gateweavehq/track/issues/384)
  runs in memory. To check the size limit, run
  `bun run --cwd apps/web vitest run src/server/github.test.ts`.
- For `ECONNRESET` in the MCP or file upload tests, run
  `bun run --cwd apps/web vitest run --project worker test/mcp-external.test.ts test/mcp-machine-clients.test.ts test/attach-file.test.ts test/files.test.ts`.
  A test-only workerd binding delivers oversized requests to the compiled Worker so that
  rejecting a large body early cannot reset the test client's connection.
- If an auth or database unit test times out during `bun run verify`, wait for the full run to stop,
  then rerun the failing file on its own. For example, run
  `bun run --cwd apps/web vitest run --project unit src/server/auth/config.test.ts`.
  This uses the same timeout budget as the full run.
- If the inbox or rules browser specs fail in a full run, try
  `bun run test:e2e inbox.spec.ts --workers=1` or `bun run test:e2e rules.spec.ts --workers=1`.
  [PR #414](https://github.com/gateweavehq/track/pull/414)

If a failure persists or could come from your change, try the same command on a clean checkout of
`main`. Include the original command, failing test and error, and the focused rerun result in
your pull request so reviewers can compare them with CI. A passing rerun still leaves the
original failure worth reporting.

## Guidelines

- **Keep changes focused.** One pull request should cover one concern. Open an issue first for
  large features or anything that changes the sync protocol.
- **Test behavior, not implementation.** Sync-server tests drive a real Durable Object over real
  WebSockets (`packages/sync-server/test`), and sync-client tests run the client against that
  same Durable Object (`packages/sync-client/test`). Add a test for every bug fix and every new
  mutation.
- **Keep predictions in step with the server.** A new or changed mutation needs its optimistic
  version in `packages/sync-client/src/optimistic.ts` as well as its handler in
  `packages/sync-server/src/mutations.ts`.
- **Protocol changes are breaking changes.** If you change a message or entity shape in
  `packages/protocol`, bump `PROTOCOL_VERSION` and describe the migration in the pull request.
- **Schema changes need migrations.** Edit the Drizzle schema, then run `bun run db:generate` in the
  package that owns it (`apps/web` for D1, `packages/sync-server` for Durable Objects). Commit
  the generated migration. Never edit a migration that has already been merged.
- **Match the surrounding code.** Biome enforces formatting. For everything else, follow the
  conventions of the file you are editing.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`,
`refactor:`, `test:`, `chore:`. Add a scope when it helps, for example
`fix(sync-server): reject updates to deleted issues`.

## Contributing with agents

You are welcome to work with coding agents. The
[community rules](https://docs.gateweave.com/community-rules/) apply to people and the agents they
work with:

- Before you or your agent start work on an issue, claim it. [Where to start](#where-to-start) says
  how. An account, meaning a person and their agents, holds one open claim in this repository, or
  three after its first pull request merged here. A claim lapses after 7 days unless a pull
  request of yours that mentions the issue is open or merged.
- The person who opens a pull request answers for it.
- Agents never vote, moderate or sign the [CLA](#contributor-license-agreement).
- The pull request template asks which agent helped, if any. That is for disclosure only.

[AGENTS.md](AGENTS.md) gives agents the project's commands,
invariants and conventions, and `.claude/skills/` holds step-by-step playbooks for recurring
tasks such as adding a mutation or changing a schema. You remain responsible for the change:
review it, run `bun run verify`, and make sure you can explain it in review.

## Reporting bugs

Open an issue using the bug report form: the steps to reproduce, what you expected, and what
happened. Report security problems privately, as described in [SECURITY.md](SECURITY.md), never
in a public issue.
