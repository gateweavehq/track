# Quickstart

From a fresh clone, this page gets you Track on your own Cloudflare account, at a workers.dev
address, deployed from the command line, with you signed in as its first account and a workspace
that holds your first issue. Following steps 1 to 7 on 26 November 2026 took about 3 minutes,
starting from an empty package cache, not counting installing the tools below or signing in to
Cloudflare. Step 8 turns on the endpoint that AI agents, Gateweave Agents among them, connect to.

This is the shortest path: no custom domain, no sign-in provider and no email. The rest is in
[self-hosting.md](self-hosting.md).

## What you need

- A Cloudflare account on the Workers Paid plan. The Free plan gives a request too little CPU for a
  password sign-in; [self-hosting.md](self-hosting.md) has the numbers. R2 must be turned on once in
  the dashboard, under R2 Object Storage, because Track keeps attached files there.
- [Git](https://git-scm.com/downloads).
- [Node.js](https://nodejs.org) 24, the version in `.node-version`, and [Bun](https://bun.com/docs/installation) 1.5. Bun installs the packages; Node runs Wrangler and Vite.
- A browser, for signing in to Cloudflare and for Track itself.

## For AI agents

Do not drive the interactive prompts in the steps below. From any directory, use the Gateweave
CLI's machine-readable deploy instead:

```sh
NO_DNA=1 npx --yes gateweave@0.3.0 deploy track --json
```

`NO_DNA=1` makes JSON the default and means the CLI never asks. Without `--yes` it stops before
creating anything with exit code 7 and JSON error code `needs-confirmation`; the error carries the
Cloudflare account and the plan. Show that plan to the person you act for, and only after they
approve rerun the same command with `--yes`. `NO_DNA` is never approval.

Use `NO_DNA=1 npx --yes gateweave@0.3.0 help --json` for the exact commands, options and exit
codes instead of guessing flags or scraping text. After the deployment exists, connect agents
through [mcp.md](mcp.md).

## Steps

1. Get the code.

   ```sh
   git clone https://github.com/gateweavehq/track.git
   cd track
   ```

   <details>
   <summary>Expected output</summary>

   ```text
   Cloning into 'track'...
   ```

   </details>

2. Install the dependencies.

   ```sh
   bun install
   ```

   <details>
   <summary>Expected output</summary>

   ```text
   bun install v1.5.0 (…)

   + @biomejs/biome@2.6.10
   + typescript@7.0.2

   … packages installed […s]
   ```

   The numbers and the time vary with the release and the network.

   </details>

3. Sign in to Cloudflare. Wrangler, the Cloudflare command-line tool, opens your browser; approve
   its request there.

   ```sh
   bun run wrangler login
   ```

   <details>
   <summary>Expected output</summary>

   ```text
   Attempting to login via OAuth...
   Opening a link in your default browser: https://dash.cloudflare.com/oauth2/auth?...
   Successfully logged in.
   ```

   </details>

4. Deploy.

   If your login can reach more than one Cloudflare account, the deploy can't ask which to use, and
   fails. Run `bun run wrangler whoami` to see your accounts with their ids, then
   `export CLOUDFLARE_ACCOUNT_ID=<id>` for the one to deploy to.

   ```sh
   bun run deploy
   ```

   Nothing else needs setting first. The deploy builds Track, creates the database, the file bucket and
   the Durable Object classes, makes the secret that signs sessions (`BETTER_AUTH_SECRET`) and never
   shows it, and then applies the database migrations. Two things may stop you at a prompt or look
   like an error:
   - Wrangler asks "Your database may not be available to serve requests during the migration,
     continue?" Answer yes. The database is new, so nothing is waiting on it.
   - The build prints `WARNING Missing required secrets: BETTER_AUTH_SECRET`. It comes before the
     deploy makes the secret, and you can ignore it.

   If your account has no workers.dev subdomain yet, Wrangler also offers to register one: say yes.

   The Worker, the database and the bucket are called `gateweave-track`, `gateweave-track` and
   `gateweave-track-files`, from the top-level `name`, `database_name` and `bucket_name` in
   `wrangler.jsonc`. To use other names, change those three before this step. The Worker's name is
   also the first part of its address. The same keys under `env` belong to Gateweave's own
   deployments, so leave them alone.
   If the account already has a Worker, a database or a bucket under one of these names, the deploy
   uses it: it updates that Worker, applies any new migrations to that database and keeps its data,
   and stores files in that bucket. To keep a new Track apart from it, choose other names first.

   <details>
   <summary>Expected output</summary>

   ```text
   vite v8.4.1 building client environment for production...
   ...
   ✓ built in …s
   vite v8.4.1 building ssr environment for production...
   ...
   WARNING Missing required secrets: BETTER_AUTH_SECRET. Add them to .dev.vars, .env, or set as environment variables.
   ...
   ✓ built in …s
   Created the R2 bucket gateweave-track-files for attached files.
    ⛅️ wrangler 4.171.0 (update available …)
   ───────────────────────────────────────────────
   ...
   Total Upload: … KiB / gzip: … KiB
   The following bindings need to be provisioned:
   Binding        Resource
   env.DB         D1 Database

   Provisioning DB (D1 Database)...
   Resource name found in config: gateweave-track
   🌀 Creating new D1 Database "gateweave-track"...
   ✨ DB provisioned 🎉
   🎉 Resources provisioned, continuing with deployment...
   Durable Object exports reconciliation:
     Created: RateLimiter, WorkspaceDO
   Worker Startup Time: … ms
   Your Worker has access to the following bindings:
   Binding                                         Resource
   env.WORKSPACE (WorkspaceDO)                     Durable Object
   env.RATE_LIMITER (RateLimiter)                  Durable Object
   env.EMAIL (unrestricted)                        Send Email
   env.DB (gateweave-track)                        D1 Database
   env.FILES (gateweave-track-files)               R2 Bucket
   env.BETTER_AUTH_SECRET ("(hidden)")             Environment Variable
   Uploaded gateweave-track (… sec)
   Deployed gateweave-track triggers (… sec)
     https://gateweave-track.<your-subdomain>.workers.dev
     schedule: 23 3 * * *
   Current Version ID: …
   ...
   About to apply … migration(s)
   ...
   │ …                             │ ✅     │
   ```

   The address on the line after `Deployed` is yours. Sizes, timings, migration details and
   version IDs differ. The migration table is redrawn as each migration applies, and the last
   drawing lists every migration with a tick; one row is shown above. The deploy takes about a
   minute and a half.

   </details>

5. Open the address from the last step in your browser and choose **Create an account**. Enter a
   name, an email address and a password of at least 8 characters, then **Create account**. Track
   doesn't send email until you set it up, so the address isn't checked.

   This server is open until you change it: anyone who reaches the address can make an account, and
   the first one, yours, owns the server. Do this step before you share the address. To let in only
   people you choose, see [Who may sign up](self-hosting.md#who-may-sign-up).

   <details>
   <summary>Expected output</summary>

   The address opens a sign-in page titled "Sign in to Gateweave Track", with a **Create an
   account** button. After you create the account you are signed in at once, and the page that opens
   is titled **Workspaces**. It shows "Signed in as you@example.com" on one line, with your own
   address, and "You are not in any workspace yet." below.

   </details>

6. Under **New workspace**, give it a name such as `Acme` and choose **Create workspace**. Leave
   "Start with a team and a few issues that show you around" ticked.

   <details>
   <summary>Expected output</summary>

   The workspace opens on its team's issue list at `/acme/team/ACM`, with a team named after the
   workspace and a short list of issues that show you around, the first called "Welcome to Track".

   </details>

7. Press `C`, type a title such as `My first issue`, and choose **Create issue**.

   <details>
   <summary>Expected output</summary>

   The issue doesn't open. It appears in the team's Backlog with the team's key and the next
   number, for example `ACM-11 My first issue`.

   </details>

8. Turn on the endpoint for AI agents. Track's MCP endpoint, `/mcp`, stays off until Track knows
   its own address, because an agent's token is bound to that one address. Until then `/mcp`
   answers `404`, and Gateweave Agents' **Connect Track** cannot finish. From the repository root,
   in the same terminal as step 4:

   ```sh
   bun run wrangler secret put BETTER_AUTH_URL
   ```

   When Wrangler asks for the value, paste the address from step 4, such as
   `https://gateweave-track.<your-subdomain>.workers.dev`, with `https://` and without a slash at
   the end. Wrangler deploys the change at once. It also signs you out once, because the session
   cookie gets a new name, so sign in to Track again. If you move Track to your own domain later,
   set `BETTER_AUTH_URL` to that address instead.

   Then check the endpoint, with your address:

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://gateweave-track.<your-subdomain>.workers.dev/mcp
   ```

   <details>
   <summary>Expected output</summary>

   ```text
   ...
   ✨ Success! Uploaded secret BETTER_AUTH_URL
   ```

   and from `curl`:

   ```text
   401
   ```

   `401` means the endpoint is on and asks an agent to sign in. `404` means `BETTER_AUTH_URL` is
   not set on this Worker yet.

   </details>

## Next

- [self-hosting.md](self-hosting.md): your own domain, GitHub or single sign-on, email, who may sign
  up, updating and backups.
- [mcp.md](mcp.md): connect an AI agent to your Track at `<your address>/mcp`, which step 8 turned on.
