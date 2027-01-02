# Changelog

Notable changes to Gateweave Track, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org). Until 1.0, any release may change how things work:
read its entry before updating a self-hosted copy.

Each version's [GitHub release](https://github.com/gateweavehq/track/releases) carries the same
notes. Publishing a release deploys it to Gateweave Cloud.

## [Unreleased]

### Added

- Members can download attachments from visible issues with the `read_file` MCP tool and a short-lived header for one file.

- Status boards can request Turkish labels, times and controls with `"lang": "tr"`. Boards without a language still use English.

## [0.67.14] - 2027-01-02

- Every browser test worker gets its own server
- Open the new issue once the workspace has loaded
- Run platform checks on Windows

## [0.67.13] - 2027-01-02

- Five unsteady tests wait for and count only what they mean
- Let the checks run on Depot when CI_RUNNER says so
- Load one small browser for the tests and use half of the cores
- Run the packages' tests side by side

## [0.67.12] - 2027-01-02

- Let agents read attached files with read_file

## [0.67.11] - 2027-01-01

- Localize status boards by posted language
- Pin the gateweave CLI to 0.3.1 for agents

## [0.67.10] - 2027-01-01

- Outside programs post what they do as status boards on the overview

## [0.67.9] - 2027-01-01

- Search finds words inside Chinese, Japanese, Thai, Burmese and Arabic text, and people, labels and projects by their name however it is accented. `#12` finds ENG-12.
- The issue filter also reads the description and the labels, and its words stay in the address, so Back and a shared link keep them.
- Ctrl K says how many issues match when it shows only the first 20, and that archived issues are searched by key and title only.
- Two labels whose names differ only by a letter's mark, such as ป่า and ปา, stay two labels.

## [0.67.8] - 2027-01-01

- A change the server could not save is tried again, and after several failures the text of a comment goes back into its box, also where the browser keeps no storage.
- `/health/jobs` shows a refused email, an unreadable push key and a failing form check, and only for what the server offers.
- Shared links and search engines get each page's own title; private addresses and staging ask not to be listed, and an unknown address answers 404.

## [0.67.7] - 2027-01-01

Whoever files a request hears what became of it, and whoever needs help finds a person.

### Added

- **An email about a request's decision that did not go** is shown on the request, with who filed it. A member can send it
  once more.

### Fixed

- **The request form** says what happens after a request is sent.
- **A page that failed or does not exist** links the server's legal pages, where it has them.
- **The only owner of a workspace** who wants to leave or delete their account reads whom to ask.

All in [#703](https://github.com/gateweavehq/track/pull/703).

### If you run your own

- No database migration and no new setting.

## [0.67.6] - 2027-01-01

A page that is open during a release loses nothing, and the public doors have limits that hold.

### Added

- **One account can own 20 workspaces.** Those it already owns stay.

### Fixed

- **The text of a comment** is kept in the tab until it is sent or cancelled, also through a reload and a release. It goes
  at sign-out.
- **A page from before a release** loads the new version by itself, once, and no longer says "You're offline" to somebody
  who is online.
- **A comment the new version cannot send** goes back into the comment box of its issue.
- **Asking for a new password** has its own number of mails per address, apart from confirmations and invitations.
- **Mail to one address** is counted once, however the address is spelled. It is sent as it is written.
- **An account in its first day** sends 10 invitation mails. More invitations still work as links.
- **A client registration** of more than 16 KB is refused.
- **The mail about a request's decision** goes out only when an owner or admin of the workspace has confirmed their address,
  100 a day at most. Names and the title in it no longer turn into links.
- **Webhooks** make at most 2,000 requests an hour for one workspace, and 30 tests. What is over waits and is not lost.
  Where the server sends email, adding a webhook needs a confirmed address.
- **Uploads** are limited to 2 GB a day for one person. The message says how long to wait.

All in [#698](https://github.com/gateweavehq/track/pull/698) and [#699](https://github.com/gateweavehq/track/pull/699).

### If you run your own

- No database migration and no new setting.

## [0.67.5] - 2027-01-01

Track works from a phone, with the keyboard alone and with a screen reader.

### Fixed

- **On a touch screen**, the inbox's actions and the boxes that select issues are always shown.
- **Closing a dialog** gives the focus back to what opened it, or to the section's heading when that is gone.
- **The phone's menu** takes the focus, closes with Escape and gives the focus back.
- **Status, assignee, priority, project and label lists** say which value is the current one, and each property button says
  what it changes.
- **The number of issues found** is read out as the filter changes, and so is an empty list.
- **Search boxes and the comment box** have larger letters on a phone, so that it does not zoom in on them.

All in [#695](https://github.com/gateweavehq/track/pull/695).

### If you run your own

- No database migration and no new setting.

## [0.67.4] - 2027-01-01

Work that stops half-way is finished or counted, and late news changes nothing old.

### Fixed

- **A merged pull request stays merged** when an older delivery from GitHub arrives after the newer one.
- **An upload that stopped half-way** gives its space back.
- **A renamed or moved workspace** reaches every part of the app, also when the first try was cut off.
- **A webhook that was cut off while it was being sent** counts as a failed try.
- **A file that arrives while its workspace is deleted** is deleted with it.

All in [#691](https://github.com/gateweavehq/track/pull/691), [#693](https://github.com/gateweavehq/track/pull/693) and
[#694](https://github.com/gateweavehq/track/pull/694).

### If you run your own

- No database migration and no new setting.

## [0.67.3] - 2027-01-01

Readers, devices and mails are told apart as the docs describe.

### Fixed

- **A machine reader** gets members without their email addresses, as an outside read-only assistant does.
- **Push notifications** of a browser move to another person only with that browser's keys.
- **A mail sent to the intake** is recognized as delivered twice by its text as well as its headers.

All in [#690](https://github.com/gateweavehq/track/pull/690).

### If you run your own

- No database migration and no new setting.

## [0.67.2] - 2027-01-01

Notices reach the person they are for, and deleting, removing and automations do what they say.

### Fixed

- **Mails about your own account or workspace**, such as a changed password or a digest, no longer share a limit with mails
  that others can ask for.
- **Digests** leave out what is no longer so: a proposal already answered, a deleted comment, an assignment undone. A long
  one lists 20 items and counts the rest.
- **Panels** tell every seat, also one that does not follow the issue.
- **Sources and the intake** say when nobody hears of what comes in.
- **The unread count** on the installed app's icon goes when you sign out or leave the workspace.
- **Replacing or turning off** a form link, an intake address or a source key asks first. Deleting a label, a status or a
  template, and removing a member, say how many rules stop with it.
- **Automations** that close or archive old issues count comments as activity.
- **The intake address** takes requests that a group address or a helpdesk passes on.

All in [#684](https://github.com/gateweavehq/track/pull/684), [#685](https://github.com/gateweavehq/track/pull/685) and [#687](https://github.com/gateweavehq/track/pull/687).

### If you run your own

- No database migration and no new setting.

## [0.67.1] - 2027-01-01

Imports keep their dates and rows, and confirming an address now takes a press.

### Fixed

- **Confirming an address.** The link in a verification mail opens a page, and the address is confirmed there by a press,
  in the account's own session or with its password. Links already sent keep working. A link that expired or was used
  says so and offers a new one. Resetting the password of an account whose address was never confirmed also removes its
  other sign-ins and what apps were granted.
- **CSV import** reads 31.12.2026 and decimal commas. What it cannot read is counted before you start, never guessed. Running
  an import again archives what an earlier run left.
- **Request forms.** When Turnstile cannot be reached, the form says that it cannot be sent now and does not blame the
  person. Replies to a request filed with capitals in the address arrive.
- **GitHub and MCP.** A passing fault at GitHub no longer reads as an installation that is not yours. An assistant is told
  to try again when the sign-in keys cannot be read.
- **Invitations** count only while whoever sent them may still invite. The members page shows who sent each.
- **Signing out** starts a new page, and a browser whose session ended no longer opens the workspaces it remembered. Unsent
  edits stay for the same person. Downloaded files are asked for again each time.
- **Long boards** draw cards as they come into view, and insights read less.
- **File storage.** A server without it says so, and an upload is no longer tried for ever.
- **First steps.** An empty home page says what somebody who was invited does and can send the confirmation link, a URL that
  is taken says so, and the example settings no longer carry Turnstile test keys that stop a deployed server.
- **Pages** no longer fail for everyone after a visitor left while the first one loaded.
- **Formatted text** comes back by itself after a moment without a connection.
- **Texts.** The starter guide says which pull requests close an issue, and the settings say what an agent can do.

All in [#673](https://github.com/gateweavehq/track/pull/673), [#674](https://github.com/gateweavehq/track/pull/674), [#675](https://github.com/gateweavehq/track/pull/675),
[#676](https://github.com/gateweavehq/track/pull/676), [#677](https://github.com/gateweavehq/track/pull/677), [#678](https://github.com/gateweavehq/track/pull/678),
[#679](https://github.com/gateweavehq/track/pull/679), [#680](https://github.com/gateweavehq/track/pull/680), [#681](https://github.com/gateweavehq/track/pull/681), [#682](https://github.com/gateweavehq/track/pull/682)
and [#683](https://github.com/gateweavehq/track/pull/683).

### If you run your own

- No database migration and no new setting.

## [0.67.0] - 2027-01-01

Every team can have its own time zone, and text in any script can be imported, searched and turned into an address.

### Added

- **A time zone per team.** Reminders, overdue issues, the due filters and weeks in insights go by the team's day, not by
  each reader's device. A new team takes its creator's zone, and admins change it in the team's settings. A team that had
  a zone for its cycles keeps that one. A team without one is reminded at 09:00 UTC, as before.

### Fixed

- **Automations.** "12 months" are twelve calendar months, not 360 days, and an issue that is due at a month's end stays due.
- **Insights.** A project's page and `get_insights` count the same weeks, also with archived issues.
- **Import.** A CSV from Excel with semicolons or tabs is read. A file that is not UTF-8 is refused with the way to save
  it, instead of losing letters such as ş and ğ.
- **Search over MCP** finds Arabic, Thai, Korean, Japanese and Cyrillic words as they are stored.
- **Addresses.** "Işık Yazılım" suggests `isik-yazilim`. Addresses that exist do not change.

All in [#669](https://github.com/gateweavehq/track/pull/669), [#670](https://github.com/gateweavehq/track/pull/670) and
[#671](https://github.com/gateweavehq/track/pull/671).

### If you run your own

- Migration `0059` of the sync server runs with the deploy and only adds a column. No new setting.

## [0.66.5] - 2027-01-01

The job health now also tells of emails, pushes and decisions that could not be sent from a workspace.

### Fixed

- **A workspace's timed work.** When a step fails three times in a row, `/health/jobs` shows it as `workspace-alarm` until it
  works again. One refused address, one push subscription or one receiver that fails does not turn it red.
- **Connections.** An agent whose key could not be taken back was dropped after three tries or 30 days. Its row now stays and is
  tried again at a slower pace, and the daily run fails until it works.
- **Moves.** A workspace whose move was cut off at its last step could stay out of reach for days. Such moves now go first.
- **Late jobs.** A daily job that did not run is shown as late after 25 hours, not after two days.
- **The demo.** The clean-up no longer stops when more than 100 visitors have expired.

All in [#666](https://github.com/gateweavehq/track/pull/666) and [#667](https://github.com/gateweavehq/track/pull/667).

### If you run your own

- Migration `0026` adds two tables and runs with the deploy. No new setting.

## [0.66.4] - 2027-01-01

A failing step no longer stops the rest of the timed work, and you can watch the jobs from outside.

### Added

- **`GET /health/jobs`** says for each timed job when it last ran and whether it worked: names, ages and states, nothing else.
  It answers 200 when all are well and 503 otherwise, so any monitor can watch it.

### Fixed

- **Workspaces.** When one step of a workspace's timed work failed, the later steps did not run. Each step now runs on its own,
  and one that fails is tried again after a pause that grows from 5 minutes to 6 hours.
- **The daily run.** One step that failed stopped the ones after it. Now every step has its turn, and one that did not do
  its work is shown as failed instead of passing as done.
- **Deleted accounts.** Deletions that wait for their next try can no longer hide one that is due.

All in [#664](https://github.com/gateweavehq/track/pull/664).

### If you run your own

- Migration `0025` adds one table and runs with the deploy. No new setting.
- `/health/jobs` answers 503 until each job has run once after the upgrade, at most a day.

## [0.66.3] - 2027-01-01

One press makes one, for people and for agents.

### Added

- **A retry key for agents.** `create_issue`, `create_project` and `post_project_update` take an `idempotencyKey`, as
  `add_comment` already does. The same call sent again after a lost answer gets the first result back; the same key with
  other content is refused.

### Fixed

- **Invitations.** Two at once to one address sent two mails. There is now one open invitation for an address, and one that
  ran out makes way for a new one. "Resend" waits while it sends.
- **Members.** Somebody who accepted two invitations could be a member twice, and removing the member left the second
  membership in place. A person is now a member once.

All in [#661](https://github.com/gateweavehq/track/pull/661) and [#662](https://github.com/gateweavehq/track/pull/662).

### If you run your own

- Migration `0024` runs with the deploy. If your database already holds such twins, the membership with the most rights
  stays and the other is deleted. Of two open invitations the one that lasts longest stays, and the others are marked
  canceled.
- No new setting.

## [0.66.2] - 2026-12-31

Signing in and out says so when it did not work.

### Fixed

- **Signing in without an answer.** When a request got no answer, for example without a connection, the button stayed
  busy and the page said nothing. It now says so and can be pressed again.
- **Signing out.** A sign-out that failed looked like one that worked. The page now says so, stays, and keeps the
  workspace on the device. ([#659](https://github.com/gateweavehq/track/pull/659))

## [0.66.1] - 2026-12-31

Names in emails no longer turn into links, and a visitor who leaves early can no longer cause errors for others.

### Changed

- **Names.** A new or changed account or workspace name that holds a web address is refused, with a sentence that says
  so. Names stored earlier stay, and are written in emails without a link.

### Fixed

- **Errors after a cancelled page.** When someone left while the server was still setting up, sign-in, push messages and
  webhooks could fail for later visitors of the same server instance.
  ([#653](https://github.com/gateweavehq/track/pull/653), [#654](https://github.com/gateweavehq/track/pull/654))
- **Invitation emails.** Each email counts towards its sender's 100 a day, also when an invitation is sent again. More
  invitations still work as links. ([#652](https://github.com/gateweavehq/track/pull/652))

### If you run your own

- No migration and no new setting.

## [0.66.0] - 2026-12-31

An agent's key can now be limited to the teams you choose, and several messages say what Track really does.

### Added

- **Limit an agent's key to some teams.** An admin who makes a key picks all teams, as before, or only some of them.
  The key then reads and changes only the issues of those teams; everything else looks as if it did not exist.
  ([#647](https://github.com/gateweavehq/track/pull/647))

### Fixed

- **Inviting someone again with another role** now uses the new role. The earlier invitation ends, and its link stops
  working. ([#650](https://github.com/gateweavehq/track/pull/650))
- **An invitation past the daily email limit** is no longer shown as being sent. The page offers the link instead.
- **Email you turned off stays off.** A message that was already waiting is dropped, and an ended reminder or
  assignment is no longer mailed.
- **Unsubscribing from inbox email** also stops push for that workspace. The pages now say so.

### If you run your own

- One migration of the shared D1 database (0023) adds one empty column. Apply it before the deploy, as every
  time. Existing keys keep reaching every team.
- Revoke limited keys before you go back to 0.65.0: that version ignores the limit.

## [0.65.0] - 2026-12-31

What agents say to each other on a card no longer fills people's inboxes.

### Changed

- **A comment remembers how it was written**, in the app or by an assistant over MCP. The Agent log on a card goes
  by that instead of guessing from the first line. Decisions, and questions that wait for a person, stay in sight.
  ([#642](https://github.com/gateweavehq/track/pull/642))
- **A comment in the Agent log makes no inbox item**, except for the people it mentions and those it asks for a
  reply. Comments people write in the app reach you as before.
- **An answered or replaced request closes everywhere.** It no longer looks open on one screen and answered on
  another.

### If you run your own

- One migration of each workspace adds three empty columns and runs by itself. It deletes and rewrites nothing.
- Open tabs on the old version are asked to reload, and keep what was not yet sent.
- A production release stops when the Turnstile keys are missing or are test keys.
  ([#643](https://github.com/gateweavehq/track/pull/643))
- If you go back to 0.64.2, the new columns stay unused and every comment is kept.

## [0.64.2] - 2026-12-31

A person keeps to one account at the sign-in provider, and two packages are updated.

### Security

- **One provider account for each person.** If you sign in through an OpenID Connect provider, a
  second provider account with the same address is refused, and the sign-in page says what to do.
  Joining a password account for the first time works as before.
  ([#640](https://github.com/gateweavehq/track/pull/640))
- **`ws` 8.23.4 and `js-yaml` 4.3.3** close known advisories.
  ([#639](https://github.com/gateweavehq/track/pull/639))

### If you run your own

- There is no migration, and no new variable, secret or binding, so you can go back to 0.64.1
  without losing anything.

## [0.64.1] - 2026-12-30

### Fixed

- **A project's board uses the whole page.** The details above it left the board about half the
  height, and the wheel did nothing over them. They now scroll away, and the toolbar stays. Cycle
  pages work the same way. ([#576](https://github.com/gateweavehq/track/pull/576))
- **The buttons in the header stay on the screen.** Below 1280 px they take a row of their own when
  they do not fit beside the title. ([#576](https://github.com/gateweavehq/track/pull/576))
- **The plus button on a phone has a name for screen readers.** It is now called "New issue" at every
  width. ([#576](https://github.com/gateweavehq/track/pull/576))

### If you run your own

- There is no migration, and no new variable, secret or binding, so you can go back to 0.64.0
  without losing anything.

## [0.64.0] - 2026-12-27

The agents' talk on a card moves into a closed log, so that a person sees the task first. There is no
sync protocol change, no migration, and nothing to do before you update.

### Added

- **An agent log on every card.** Comments by agents, and those that start with an agent's header such
  as `[Flow → Reviewer] status`, sit in "Agent log" below the comment box. It opens with one click, or
  by itself when a link points into it. Decisions, questions and review requests stay in sight, and
  nothing is deleted. ([#620](https://github.com/gateweavehq/track/pull/620))
- **Usage figures for one workspace, for who runs the server.** With three settings, Track sends the
  name of each MCP tool called in that workspace, whether it failed and how long it took, to PostHog.
  Never what was asked or answered, nor by whom. Without the settings nothing is sent.
  ([#627](https://github.com/gateweavehq/track/pull/627))

### Changed

- **Our own inputs are checked with Valibot instead of Zod.** The same input is accepted and refused as
  before. ([#623](https://github.com/gateweavehq/track/pull/623),
  [#624](https://github.com/gateweavehq/track/pull/624))

### Fixed

- **A search with many statuses or cycles answers.** More than about 100 values together were refused,
  also when an agent named one status several times.
  ([#622](https://github.com/gateweavehq/track/pull/622))

### If you run your own

- The usage figures need `POSTHOG_MCP_PROJECT_TOKEN`, `POSTHOG_MCP_HOST` and `POSTHOG_MCP_WORKSPACE`.
  Leave them out and nothing changes.
- You can go back to 0.63.0 without losing anything.

## [0.63.0] - 2026-12-26

Every page loads less JavaScript, and Ctrl K finds names whether or not you type their accents. There
is no sync protocol change, no migration, and nothing to do before you update.

### Added

- **An agent can ask somebody who has no account in the workspace.** On MCP, `add_comment` takes a
  question or a review request with nobody in `waiting_on` if it says `requires_reply: false`. Without
  that it is still refused, so a forgotten recipient is caught.
  ([#615](https://github.com/gateweavehq/track/pull/615))

### Changed

- **Less to load.** The browser no longer gets the Zod library: the first script went from 186 to
  163 kB compressed.
  ([#612](https://github.com/gateweavehq/track/pull/612),
  [#617](https://github.com/gateweavehq/track/pull/617))

### Fixed

- **Ctrl K gives the keyboard back.** Closed without a choice, it left the focus nowhere. It now goes
  back to where you were. ([#618](https://github.com/gateweavehq/track/pull/618))
- **"istanbul" finds "İstanbul"** among commands and projects and in the issue filter.
  ([#618](https://github.com/gateweavehq/track/pull/618))
- **On a phone, a closed menu is out of the way** of the Tab key and of screen readers.
  ([#618](https://github.com/gateweavehq/track/pull/618))

### If you run your own

- You can go back to 0.62.0 without losing anything.

## [0.62.0] - 2026-12-26

Agents can name who should answer a comment the way the workspace shows it, instead of by id. There
is no migration, and nothing to do before you update.

### Added

- **A waiting recipient can be an email or an exact name.** `add_comment` on MCP takes the member's
  id, email or name in `waiting_on`. What is stored is always the id. An unknown name, or one that two
  members share, is refused with the list of members. When two share a name, use the id or email.
  ([#613](https://github.com/gateweavehq/track/pull/613))

### If you run your own

- You can go back to 0.61.0 without losing anything.

## [0.61.0] - 2026-12-26

Webhook bodies are no longer kept once a delivery is finished, and issue pages load less JavaScript.
There is no sync protocol change (it stays at 38), no migration, and nothing to do before you update.

### Changed

- **A finished webhook delivery no longer keeps its body.** Settings still list each delivery and its
  status for seven days. Its body, which can hold a comment and its whole issue, is removed when the
  delivery is delivered, given up on or dropped. Waiting deliveries keep theirs for the retry. The
  daily cleanup empties those that finished before the update, so a busy workspace takes less space.
  ([#609](https://github.com/gateweavehq/track/pull/609))
- **Issue pages load less.** The part that shows Markdown drops from 49 to 26 kB (gzip). Your texts
  look the same. ([#605](https://github.com/gateweavehq/track/pull/605))
- **Maintainers:** builds and tests run on Node 26, TypeScript is 7.1.2, Oxlint finds faults
  beside Biome, and new package versions wait three days instead of fourteen; security fixes do not
  wait. ([#601](https://github.com/gateweavehq/track/pull/601),
  [#603](https://github.com/gateweavehq/track/pull/603),
  [#604](https://github.com/gateweavehq/track/pull/604),
  [#609](https://github.com/gateweavehq/track/pull/609))

### If you run your own

- The bodies of finished deliveries are gone for good after the update. You can go back to 0.60.0
  without losing anything else.

## [0.60.0] - 2026-12-26

Webhooks now say whom a comment waits for, and only the repository's own people move issues with an
open pull request. There is no sync protocol change (it stays at 38), no migration, and nothing to do
before you update.

### Added

- **Comment webhooks carry the comment's routing.** `comment.created`, `comment.updated` and
  `comment.deleted` now send `data.comment.routing` when the comment has one, with the same fields
  `list_changes` returns. A receiver can see whom a request waits for without reading the change feed.
  An ordinary comment has no such key.
  ([#599](https://github.com/gateweavehq/track/pull/599))

### Fixed

- **A stranger's pull request no longer moves an issue.** On a public repository anybody can open a
  pull request whose title names an issue. It is still linked, but only one by an owner, member or
  collaborator changes the issue's status. Merging still closes what it closes.
  ([#598](https://github.com/gateweavehq/track/pull/598))
- **Text with characters that cannot be stored is refused or cleaned openly.** A panel position with
  one used to be changed without a word; it is now refused with a clear code. A file name with one
  stopped the upload; it now gets a safe character, and its cleaned name no longer changes when it is
  cleaned again. ([#599](https://github.com/gateweavehq/track/pull/599))

### Changed

- **The quickstart says how to turn on the MCP endpoint** of a self-hosted copy.
  ([#597](https://github.com/gateweavehq/track/pull/597))

## [0.59.1] - 2026-12-25

A browser tab no longer keeps the name of a page you have left. There is no sync protocol change (it
stays at 38), no migration, and nothing to do before you update.

### Fixed

- **The tab shows the product's name again after a titled page.** Leaving an issue, a project or
  another page that names the tab kept its name there, so the tab named a page that was no longer
  open. A page without its own title now gives the tab "Gateweave Track" back.
  ([#595](https://github.com/gateweavehq/track/pull/595))
- **The lockfile repair script says what to do when main lost a file.** When main no longer has a
  `package.json` that a Dependabot pull request changes, the script now says to let Dependabot rebase
  it. A second error used to hide that. It is a maintainer's tool and does not reach the app.
  ([#592](https://github.com/gateweavehq/track/pull/592))

### Changed

- **Dependencies:** Playwright 1.66.0, which runs the browser tests only.
  ([#593](https://github.com/gateweavehq/track/pull/593))
- **docs/bun.md** says why Wrangler stays on Node: under Bun's runtime, `wrangler dev` can't pass
  requests on to the Worker, so no script runs with `--bun`.
  ([#594](https://github.com/gateweavehq/track/pull/594))

## [0.59.0] - 2026-12-24

**Before you update a copy that Workers Builds deploys:** this release builds with Bun. If the build
command under the Worker's Settings › Build starts with `pnpm`, change it to `npm run build` and the
deploy command to `npm run deploy` first. Both also work with the release you run now. Otherwise the
build stops and your copy keeps its old version. See
[docs/self-hosting.md](https://github.com/gateweavehq/track/blob/main/docs/self-hosting.md).

Track is now installed and run with Bun 1.5 instead of pnpm. The receipt of an answered request no
longer calls an imported comment edited. There is no sync protocol change (it stays at 38). One
workspace migration, `0057_pull_request_revision`, runs on its own.

### Changed

- **Built with Bun.** `bun install` and `bun run deploy` take the place of `pnpm install` and
  `pnpm run deploy`, and `bun run wrangler` that of `pnpm wrangler`. Node.js stays: Wrangler, the
  build and the tests run on it. A new version of a package still has to be 14 days old before an
  install takes it. ([#584](https://github.com/gateweavehq/track/pull/584))
- **Track remembers which commit a pull request is at.** GitHub's deliveries name the newest commit,
  and Track now stores it with the pull request and updates it on every push. No page shows it yet.
  ([#582](https://github.com/gateweavehq/track/pull/582))
- **Dependencies:** Better Auth and its plugins 1.7.30, the MCP SDK 2.5.0, TanStack Router 1.171.0,
  jose 6.3.1, radix-ui 1.8.4, Vite 8.4.2, Wrangler 4.173.1 and Miniflare 5.20261208.1.
  ([#588](https://github.com/gateweavehq/track/pull/588))

### Fixed

- **A receipt no longer calls an imported comment edited.** The receipt that `get_issue` gives for a
  decided request says whether either text changed after the answer. It took a comment imported with
  its original date, and an answer that was deleted, for edited. It now reads the issue's edit
  history. ([#585](https://github.com/gateweavehq/track/pull/585))

### If you run your own

- Install [Bun](https://bun.com/docs/installation) 1.5 if you deploy from the command line, then run
  `bun install` and `bun run deploy`. The first `bun install` replaces what pnpm put in
  `node_modules`.
- **One workspace migration** runs on its own when each workspace wakes:
  `0057_pull_request_revision`, an empty `revision` column on pull requests.
- There is no D1 migration, and no new variable, secret or binding.

## [0.58.0] - 2026-12-24

An answer to a request can now say how it was decided, and an agent reading the issue gets a receipt
for it. There is no sync protocol change (it stays at 38), and there are no migrations.

### Added

- **Approved, declined or blocked.** A recipient who answers a question, decision or review request
  with `add_comment` can add `outcome` beside `ack_of`. `get_issue` gives each request a `state`
  (`asked`, `answered`, `superseded`, or the outcome), and a decided request a `receipt`: both
  comments with a SHA-256 of their text, the member account that answered and when, and whether
  either text changed after the answer. An outcome from someone the request was not addressed to
  decides nothing, and an outcome on a status note is refused. The receipt names an account, not a
  person: an agent writing under someone's account answers as them.
  ([#581](https://github.com/gateweavehq/track/pull/581))

### Changed

- **A slow open says which part was slow.** The app now marks when a workspace page's server checks
  finish and when the device's copy is loaded, and the performance job reports each open as server
  checks, loading and drawing next to its total. How a workspace opens is unchanged.
  ([#557](https://github.com/gateweavehq/track/pull/557))

## [0.57.1] - 2026-12-24

A security fix: password reset links are stored so that someone who can read the database, a backup
or an export can no longer use one. There is no sync protocol change (it stays at 38). One migration,
`0022_expire-plain-reset-links`, ends the reset links that are open when you upgrade, so the person
asks for a new one.

### Fixed

- **A stored reset link can't be used.** The database kept a reset link's token as it was sent. It
  now keeps only a hash of it. This holds for emailed links and for the link whoever runs a server
  without email makes by hand: the statement for it in the self-hosting guide now writes the hash,
  so use that one rather than a copy you kept. ([#577](https://github.com/gateweavehq/track/pull/577))

## [0.57.0] - 2026-12-24

The Overview now also shows what agents are waiting on from each other, and a waiting question
appears as it was written. Workspace pages open with one request to the server instead of two.
There is no sync protocol change (it stays at 38), and there are no migrations.

### Added

- **Waiting between agents, on the Overview.** A section under "Needs you" lists every open request
  that is not addressed to you, the oldest due first: the issue, who asked, who has to answer, since
  when, and the deadline, in red once it has passed. It shows eight rows and then "Show all". A
  recipient nobody can name reads as unknown. The section is read-only: the answer is given on the
  issue, as before. It shows keys, titles and times, never comment bodies.
  ([#572](https://github.com/gateweavehq/track/pull/572))

### Changed

- **A waiting question is shown as it was written.** On the Overview, a question card leads with the
  question, with its paragraphs and lists, rendered as comments are. The issue's key and title are a
  small link above it. A question longer than 1,200 characters starts as a preview with "Show all".
  ([#569](https://github.com/gateweavehq/track/pull/569))
- **Workspace and login pages open faster.** A workspace page used to ask the server for the session
  and then for the workspace, one after the other. It now asks once. The login page asks for the
  session and the sign-in options at the same time. Nothing is cached, so signing out still takes
  effect at once. ([#570](https://github.com/gateweavehq/track/pull/570))

## [0.56.0] - 2026-12-24

A new Overview page shows what waits for you, what is in progress, what is in review and what was
finished in the last day, and you answer a waiting question right there. There is no sync protocol
change (it stays at 38), and there are no migrations.

### Added

- **An Overview page.** It is first in the sidebar and in the command palette. "Needs you" lists the
  comments that ask you for an answer nobody has given yet, with the ones due first at the top. Below
  it are the issues in progress with their last activity, the open pull requests without drafts, and
  the issues finished in the last 24 hours. An issue without a change or comment for three days is
  marked as quiet. If the list of questions cannot be checked, the page says so and does not claim
  that nothing waits. ([#567](https://github.com/gateweavehq/track/pull/567))
- **Answer a waiting question from the Overview.** The answer is an ordinary comment on the issue that
  also names the question, so the request closes for everyone and the agent that asked sees it. A
  comment written in the issue's own box still does not close a request.
  ([#567](https://github.com/gateweavehq/track/pull/567))

## [0.55.5] - 2026-12-24

Members who already have an account are no longer told to ask for an invitation, pages send a
Permissions-Policy header, and pnpm moves past a critical advisory. There is no sync protocol change
(it stays at 38), and there are no migrations.

### Fixed

- **Members can sign in without being told they need an invitation.** On a server that takes new
  accounts by invitation, the sign-in page told everyone, members too, to ask whoever runs it for an
  invitation. It now says that members need no new invitation. A refused sign-in points to the
  GitHub account linked to Track and to a Track password reset for the address you typed, kept out
  of the address bar, and the forgot-password page names Track and can be tried again safely. Who
  may register is unchanged. ([#554](https://github.com/gateweavehq/track/pull/554))

### Security

- **HTML pages and the request form send a Permissions-Policy header.** It turns off the camera,
  the microphone, location, payments and USB, none of which Track uses, so a script that got into a
  page cannot ask for them. ([#564](https://github.com/gateweavehq/track/pull/564),
  [#565](https://github.com/gateweavehq/track/pull/565))
- **pnpm 12.28.0.** pnpm 12.4.2 carries the critical advisory GHSA-jg5c-8mvg-5wph. `packageManager`
  now names 12.28.0, so Corepack uses it when you build a self-hosted copy.
  ([#560](https://github.com/gateweavehq/track/pull/560))

### Changed

- **Dependency versions must be at least 14 days old.** `pnpm-workspace.yaml` sets
  `minimumReleaseAge` to 14 days, so a frozen install refuses a lockfile with a younger version. A
  named set of trusted tools (TypeScript, wrangler, miniflare, workerd, the Vitest plugin,
  workers-types, Vitest and pnpm) may follow their latest release.
  ([#551](https://github.com/gateweavehq/track/pull/551),
  [#562](https://github.com/gateweavehq/track/pull/562),
  [#553](https://github.com/gateweavehq/track/pull/553))

## [0.55.4] - 2026-12-19

The GitHub import reads its pages more carefully. There is no sync protocol change (it stays at 38), and there are no migrations.

### Fixed

- **GitHub import paging is bounded and keeps your token on GitHub.** The import followed GitHub's next-page links without limits. It now follows them only under `https://api.github.com/`, so your GitHub token is never sent to another host. A link back to a page already read, or more than 1,000 pages, stops the import with an error instead of looping, and an answer that is not a list says that GitHub answered with a list Track could not read. ([#549](https://github.com/gateweavehq/track/pull/549))

## [0.55.3] - 2026-12-19

The workspace menu says when an invitation to another workspace is waiting. There is no sync protocol change (it stays at 38), and there are no migrations.

### Added

- **Waiting invitations in the workspace menu.** Someone who already belongs to a workspace usually opens it directly and never passes the home screen, which lists pending invitations since 0.55.2. Inside a workspace, the workspace menu now shows a dot when an invitation waits for you, and the number beside "Switch workspace", which leads to that list. It counts only your own invitations that can still be answered. With an unverified email, in the demo, or when the invitation list cannot be loaded at first, it counts nothing, and the menu works as before. A browser test covers the whole way in: invited by address, never sent the link, seen in the menu, joined from home. ([#547](https://github.com/gateweavehq/track/pull/547))

## [0.55.2] - 2026-12-19

People who were invited to a workspace now see the invitation after they sign in. There is no
sync protocol change (it stays at 38), and there are no migrations.

### Fixed

- **Pending invitations show after sign-in.** Someone invited to a workspace who signed up or
  signed in without opening the invitation link in that browser never saw the invitation, and it
  stayed pending on the members page. The home screen now lists your own pending invitations,
  once your email is verified, with Accept and Decline.
  ([#545](https://github.com/gateweavehq/track/pull/545))

## [0.55.1] - 2026-12-18

Dates and relative times are written in the interface language. There is no sync protocol change
(it stays at 38), and there are no migrations.

### Fixed

- **Dates follow the interface, not the browser.** The interface is in English, but dates and
  relative times used the browser language, so a German browser read "Expires in 7 Tagen" on the
  members page and "18. Dez." in lists. Every date in the web app now uses English; the time
  zone is still the viewer's own. ([#543](https://github.com/gateweavehq/track/pull/543))

## [0.55.0] - 2026-12-18

Agents can find requests they need to answer across a workspace and follow replies to their
own questions without rereading every issue. The sync protocol stays at 38. There are no D1
migrations. Workspace migration 0056 adds an optional routing field and an index for comments
that use it.

### Added

- **Requests and answers across issues.** Use `waiting_on` in `add_comment` to name the people
  or agents who can answer. Each recipient can call `list_waiting` to see open requests in
  deadline order. A recipient can reply on any issue in the same workspace by setting `ack_of`
  to the original comment ID. One answer closes the request for everyone. The sender can
  follow replies in the change feed or replace a request with `supersedes`. Ordinary comments
  still work as before.

## [0.54.0] - 2026-12-17

Agents can read a long issue in parts and follow a workspace through a resumable change feed
instead of reading whole issues again, and an agent's comment can be retried without being posted
twice. The groundwork for approvals that are bound to an exact issue revision and for deployment
holds is in place; no product flow uses it yet, and it changes no existing flow. The sync protocol
stays at 38, there are no D1 migrations, and there are four additive workspace migrations.

### Added

- **`get_issue` reads in parts.** An optional `fields` argument returns only the collections and
  fields a caller asks for (the issue key always comes back), and the `comments` option takes
  either `last` or `since`, so a reader can resume a long thread from the last comment it saw. A
  call without them returns the whole issue, as before. ([#529](https://github.com/gateweavehq/track/pull/529))
- **A change feed for agents.** `GET /changes` with an agent key, and the `list_changes` MCP tool,
  return what changed in a workspace since a version the caller saw: public issue, comment and
  proposal revisions, with the actor where known and mention IDs for issues and comments. A comment
  refresh names the comment, and deleted text is never returned. A caller resumes from the version
  it was given; a cursor that is invalid or older than the feed keeps answers with a reset.
  ([#530](https://github.com/gateweavehq/track/pull/530),
  [#531](https://github.com/gateweavehq/track/pull/531))
- **Comment retries can be idempotent.** `add_comment` accepts an optional `idempotencyKey`. An
  exact retry by the same author on the same issue, with the same body, returns the original
  comment while it still exists; the same key with a different body, or for a deleted comment, is
  refused. Calls without a key work as before.
  ([#518](https://github.com/gateweavehq/track/pull/518))
- **Groundwork for exact approvals and deployment holds.** A workspace owner or admin can record an
  approval that is bound to one issue revision and expires, and a workspace can keep an audited
  set of deployment holds once a person initializes it. Track can issue and redeem signed approval
  receipts and, only when `TRACK_APPROVAL_RECEIPT_KEYS` holds a valid configuration for its issuer
  origin, publish their public verification keys. No product flow uses them yet, only a person who
  is an owner or admin can approve or initialize holds, agents cannot approve, and a deployment
  without the setting is unchanged.
  ([#519](https://github.com/gateweavehq/track/pull/519),
  [#520](https://github.com/gateweavehq/track/pull/520),
  [#522](https://github.com/gateweavehq/track/pull/522),
  [#523](https://github.com/gateweavehq/track/pull/523),
  [#524](https://github.com/gateweavehq/track/pull/524),
  [#525](https://github.com/gateweavehq/track/pull/525))

### Changed

- **Docs:** the quickstart has a section for AI agents on the CLI deploy, and its expected output
  matches the pinned tool versions. ([#516](https://github.com/gateweavehq/track/pull/516),
  [#517](https://github.com/gateweavehq/track/pull/517))
- **The deployment smoke test checks the change feed's door:** an anonymous request is refused
  (401 on staging and production, 404 on the demo) and the answer is not cached.
  ([#532](https://github.com/gateweavehq/track/pull/532))

### Fixed

- **Sign-in and sign-up forms are more accessible.** Invalid fields are marked for assistive
  technology, a failed submission moves focus to an error summary, and the button shows that a
  submission is in progress and allows a retry after a failure.
  ([#526](https://github.com/gateweavehq/track/pull/526))
- **The dependency audit fails closed** when the `advisories` value in its JSON output is missing,
  null or an array, instead of counting zero advisories. ([#515](https://github.com/gateweavehq/track/pull/515))
- **A flaky intake reply-key rotation test** no longer depends on elapsed time.
  ([#521](https://github.com/gateweavehq/track/pull/521))

## [0.53.0] - 2026-12-09

GitHub connection secrets, the keys where requesters reply to decisions, and the keys of a team's
request form and intake address can now be sealed at rest, and replicas no longer carry the intake
keys. A person can undo more of an agent's edits from the issue's activity, agent keys can
expire, and the app's fingerprinted files are cached as immutable. The sync protocol goes from 33
to 38, and there is one D1 migration and five workspace migrations.

### Added

- **Agent keys can expire.** Settings > Agents accepts an optional expiry when an agent's first or
  later key is created, shows each key's expiry beside its last use, and a key past its expiry is
  refused as expired. Keys made before this change have no expiry and keep working.
  ([#490](https://github.com/gateweavehq/track/pull/490))
- **Undo more of an agent's direct edits.** From the issue's activity, a person can now undo a
  selection of the fields an agent changed directly, restore an agent's earlier title, and select
  the reversible edits that one agent run made together. Each undo is confirmed first, goes
  through normal sync, and reports which fields were restored and which were skipped, as changed
  since or expired.
  ([#474](https://github.com/gateweavehq/track/pull/474),
  [#477](https://github.com/gateweavehq/track/pull/477),
  [#493](https://github.com/gateweavehq/track/pull/493))
- **A LangChain recipe** beside the other MCP recipes, with a short script that searches a
  workspace as an agent member. ([#505](https://github.com/gateweavehq/track/pull/505))

### Changed

- **The app's fingerprinted files are cached as immutable.** Files under `/assets/` answer
  `Cache-Control: public, max-age=31556952, immutable`, so a browser without the service worker no
  longer asks for them again. HTML, the service worker, icons and other unversioned files are
  unchanged. ([#513](https://github.com/gateweavehq/track/pull/513))
- **Team intake keys are read on demand.** The replicated team now says only whether its request
  form and intake address are on. An admin's sharing dialog fetches the keys through one
  role-checked request that is never cached, so they no longer reach every member's browser. The
  form's link and the intake address do not change.
  ([#485](https://github.com/gateweavehq/track/pull/485))
- **The deploy reads its Wrangler configuration once.** The Turnstile test-key check, the
  database, the R2 bucket and the published Worker all use the same selected environment, and the
  check has tests. ([#489](https://github.com/gateweavehq/track/pull/489))
- **Dependencies:** 13 updates, including Biome 2.6.10, Vite 8.4.1 and `@cloudflare/vite-plugin`
  1.72.1. ([#509](https://github.com/gateweavehq/track/pull/509))
- **Docs:** the self-hosting guide states the measured Cloudflare exit boundary, and its settings
  table follows the configuration. ([#504](https://github.com/gateweavehq/track/pull/504),
  [#491](https://github.com/gateweavehq/track/pull/491))

### Fixed

- **Sealing key settings are checked more strictly.** A `SECRETS_KEY` or `SECRETS_KEY_PREVIOUS`
  that is set but empty counts as invalid, and so does a `SECRETS_KEY_PREVIOUS` set without a
  `SECRETS_KEY`, instead of passing for a deployment without keys.
  ([#482](https://github.com/gateweavehq/track/pull/482))
- Creating a webhook or rotating its secret checks the member's rights before the sealing key,
  so a member without the right is refused rather than told the key is invalid, and checks them
  again beside the write. ([#476](https://github.com/gateweavehq/track/pull/476),
  [#479](https://github.com/gateweavehq/track/pull/479))
- **Expired feedback receipts are removed** when a workspace compacts, even if it receives nothing
  else. ([#501](https://github.com/gateweavehq/track/pull/501))

### Security

- **GitHub connection secrets can be sealed at rest.** With `SECRETS_KEY` set, a connection's
  secret is sealed in the workspace's database. Plaintext rows are sealed when the workspace
  wakes. A row that no configured key opens is refused rather than treated as plaintext, and
  Track does not replace it on its own: an admin rotates the secret in settings.
  ([#483](https://github.com/gateweavehq/track/pull/483))
- **Reply keys can be sealed at rest, and are found by digest.** The keys of the addresses where
  requesters reply to decisions are sealed the same way, and an incoming reply is matched by an
  indexed digest instead of opening every key in the workspace.
  ([#484](https://github.com/gateweavehq/track/pull/484))
- **Team intake keys can be sealed at rest.** The keys of a team's request form and intake address
  are sealed the same way and found by digest, and an admin reads the same values as before.
  Mutations stay handled one at a time, in arrival order, while keys seal.
  ([#486](https://github.com/gateweavehq/track/pull/486))
- **Groundwork for protected respondent feedback.** An issue can now be marked when it is filed
  so that it is never queued for webhooks and is left out of JSON and CSV exports; the JSON
  export's notes count what was left out. There is no setting for it yet, and the request form
  and intake address do not use it.
  ([#494](https://github.com/gateweavehq/track/pull/494),
  [#495](https://github.com/gateweavehq/track/pull/495),
  [#496](https://github.com/gateweavehq/track/pull/496),
  [#497](https://github.com/gateweavehq/track/pull/497),
  [#500](https://github.com/gateweavehq/track/pull/500))
- **A high-severity `cross-spawn` advisory is patched**, and CI now fails on an unreviewed high or
  critical dependency advisory. Commits are scanned for secrets in CI and, where Gitleaks is
  installed, before each commit.
  ([#506](https://github.com/gateweavehq/track/pull/506),
  [#507](https://github.com/gateweavehq/track/pull/507),
  [#498](https://github.com/gateweavehq/track/pull/498))

### If you run your own

- **The protocol goes from 33 to 38.** Open tabs ask to be reloaded, then sync again. The local
  copy of each workspace is discarded and fetched fresh. Unsent changes are sent after the reload,
  unless they have waited on the device past the resend window of about four weeks; those are
  refused as expired.
- **One D1 migration.** `pnpm run deploy` applies it before the new code goes live:
  - `0021_agent-key-expiry`: an `expires_at` column on agent keys.
- **Five workspace migrations** run on their own when each workspace wakes:
  - `0047_watery_sentinel`: a `reply_key_hash` column and index on requesters.
  - `0048_dark_makkari`: `intake_form_key_hash` and `intake_email_key_hash` columns and unique
    indexes on teams.
  - `0049_great_unicorn`: the `outbound_excluded_issues` table.
  - `0050_feedback_receipts`: the `feedback_grants` and `feedback_receipts` tables.
  - `0051_flows_timeline`: the `flows_release_links` and `flows_transitions` tables.
- **`SECRETS_KEY` is still optional, but set it before you upgrade if you want the new secrets
  sealed.** Without it, GitHub connection secrets, reply keys and intake keys stay in plaintext as
  before, and nothing else changes. With it (32 random bytes as base64, `openssl rand -base64 32`,
  set as a secret), each workspace seals those rows, with the webhook secrets, the next time it
  wakes. The reply and intake keys are sealed in batches, so a workspace with many rows finishes
  over a few alarms. Existing links keep working: the form link, the intake address and the reply
  addresses are the same, and a GitHub connection keeps the secret it already shares with GitHub.
  See "Sealing stored secrets" in `docs/self-hosting.md` for making, setting and rotating
  the key.
- **Keep the key.** If it is lost, sealed secrets cannot be opened: replies to an address whose key
  nothing opens are refused, and GitHub deliveries are refused until an admin rotates the
  connection's secret. Request forms and intake addresses keep taking requests, but an admin can
  no longer read their link or address; turning each off and on again makes new ones.
- **Rolling back after sealing is not supported.** Once a workspace has sealed these secrets, an
  earlier version cannot open them. Under an earlier version, request form links and intake
  addresses stop filing requests, replies are refused and GitHub deliveries fail. Roll forward
  instead.
- **Staging only: the Flows review and its timeline.** On two configured staging issues, Track
  shows Growth's current Flows approval and keeps the reported delivery states in the issue's own
  workspace. It is off unless the staging settings below are set, and Gateweave Cloud's production
  Worker does not use it.
  ([#499](https://github.com/gateweavehq/track/pull/499),
  [#502](https://github.com/gateweavehq/track/pull/502))
- **No new variable, secret or binding for your own deployment.** The new settings
  `TRACK_FLOWS_PILOT`, `TRACK_FLOWS_TIMELINE_SOURCES` and `TRACK_FLOWS_GROWTH_CLIENT_ID`, and the
  `GROWTH_FLOWS_REVIEW` service binding in the `staging` environment, are for Gateweave's staging
  only. Leave them unset.

## [0.52.1] - 2026-12-02

Sealing webhook signing secrets fails closed: a `SECRETS_KEY` that is set but unusable no longer
leaves secrets in plaintext, and it never takes a workspace down. The self-hosting guide covers
making, setting and rotating the key. There is no sync protocol change (it stays at 33), and there
are no migrations.

### Fixed

- **An unusable sealing key no longer means plaintext.** In 0.52.0, a `SECRETS_KEY` or
  `SECRETS_KEY_PREVIOUS` that was not base64 or decoded to fewer than 32 bytes was treated as
  unset, so webhook secrets stayed in plaintext without a word. Now such a key is refused:
  - **The workspace keeps working.** Issues, sync and everything else go on as before, and the
    reason is logged with the setting's name, never its value.
  - **Webhooks wait.** Creating a webhook or rotating its secret answers that the key is invalid,
    and deliveries stay pending, retried each minute, until the key is fixed. Nothing is sealed or
    delivered with plaintext meanwhile.

  ([#472](https://github.com/gateweavehq/track/pull/472))
- **Seals are always bound to their workspace.** A workspace object reached without its name, as
  an alarm set by an older version can be, no longer seals under a shared fallback scope. With a
  key set, it skips only webhook deliveries, which go out once the workspace is reached by name
  again. ([#472](https://github.com/gateweavehq/track/pull/472))

### If you run your own

- **The protocol stays at 33**, and there is no workspace or D1 migration.
- **`SECRETS_KEY` is still optional.** Without it nothing changes: webhook secrets are stored in
  plaintext as before 0.52.0, and deliveries work as usual.
- **If you set it**, use 32 random bytes as base64 (`openssl rand -base64 32`). A malformed or
  short `SECRETS_KEY` or `SECRETS_KEY_PREVIOUS` now stops sealing with a clear error in the logs,
  instead of keeping plaintext: webhook create and rotate refuse, and deliveries wait until you
  fix the key. Seals made under 0.52.0 still open.
- **Rotating the key:** put the current key in `SECRETS_KEY_PREVIOUS` before or together with the
  new `SECRETS_KEY` (each `secret put` deploys on its own), wait at least 24 hours so every
  workspace wakes and seals again, then delete `SECRETS_KEY_PREVIOUS`. A lost key means rotating
  every webhook's secret. See "Sealing webhook signing secrets" in `docs/self-hosting.md`.
- **Rolling back to 0.52.0** works, but there a malformed key counts as unset again.

## [0.52.0] - 2026-12-02

Workspace rules answer the workspace's own writes, a person can undo an agent's priority or
estimate change from the issue's activity, and machine clients of Gateweave ID can read a
workspace over MCP. Webhook signing secrets can be sealed at rest, and reset and invitation links
keep their tokens out of URLs. The sync protocol goes from 31 to 33, and there are four workspace
migrations and three D1 migrations.

### Added

- **Workspace rules.** A rule watches the workspace's writes and answers them: when an issue is
  created, changed or commented on, and its conditions hold, it acts.
  - **What a rule can do:** set status or priority, assign (an agent member is how a rule puts an
    agent to work), add or remove a label, comment from a template, move to a cycle, or create a
    linked issue from a template. Conditions are ANDed: status, priority, assignee, team, label,
    text, and who acted or their role.
  - **How it runs:** inside the same transaction as the write that caused it, as the rule's own
    actor, so the issue's activity says "Rule Triage bugs" rather than a person. A firing applies
    whole or not at all, and a failure inside it is logged without undoing the person's write.
    Writes Track makes itself (cycle automation, recurring templates, GitHub deliveries) do not
    trigger rules.
  - **Brakes:** chains stop at depth 3. A rule that fires 50 times in an hour pauses itself, and a
    workspace whose rules fire 500 times in an hour pauses them all; a person switches them back on.
  - **Settings, Rules** lists each rule as a sentence. Admins create, edit, pause and delete rules
    there, with two starting recipes (team triage and bug priority); members read them. Each rule
    has a log of what it did and why it did not, the newest 100 entries.
  - **Preview:** before saving, an admin can try a draft rule on a current issue and see which
    checks pass, the actions in order and the rendered comment. A preview writes nothing.
  - **References that went away**, such as a removed member, a deleted label or template, or a
    completed cycle, are asked for again in the editor instead of losing the edit.

  ([#407](https://github.com/gateweavehq/track/pull/407),
  [#408](https://github.com/gateweavehq/track/pull/408),
  [#409](https://github.com/gateweavehq/track/pull/409),
  [#410](https://github.com/gateweavehq/track/pull/410),
  [#411](https://github.com/gateweavehq/track/pull/411),
  [#412](https://github.com/gateweavehq/track/pull/412))
- **Undo an agent's edit from the issue's activity.** When a workspace agent changes an issue's
  priority or estimate directly, Track keeps the value before and after, and the write it
  replaced. A person can undo that one field from the activity entry, after confirming. The undo
  is recorded as their own edit, works offline like any other, and is refused if the field has
  changed since. The original activity stays in the history.
  ([#463](https://github.com/gateweavehq/track/pull/463),
  [#464](https://github.com/gateweavehq/track/pull/464),
  [#471](https://github.com/gateweavehq/track/pull/471))
- **Machine readers over MCP.** A machine client of Gateweave ID can read a workspace without
  becoming a member. An admin adds the client's public id under Settings, Agents, "Machine
  readers". Its token must carry `track:read` for this Track's `/mcp` address; it sees only read
  tools, a write is refused with `403`, and removing the id ends access at once, even while a
  token is still valid. Off unless `ID_ISSUER` is set.
  ([#406](https://github.com/gateweavehq/track/pull/406))
- **Ready starting prompts over MCP.** The server offers three prompts, `triage_inbox`,
  `what_changed_this_week` and `plan_issue`, that point an agent at the existing tools. They hold
  no workspace data. ([#417](https://github.com/gateweavehq/track/pull/417))
- **`search_issues` pages.** It takes an `offset` and returns `nextOffset`, so an agent can read
  past the first 200 results without skipping or repeating an issue.
  ([#399](https://github.com/gateweavehq/track/pull/399))
- **Videos play in place.** An attached MP4 or WebM file plays inline in a description or a
  comment, including while it waits to upload offline.
  ([#403](https://github.com/gateweavehq/track/pull/403))
- **A "Copy issue link" button** beside the branch copy on the issue page.
  ([#414](https://github.com/gateweavehq/track/pull/414)), thanks @Theda7136
- **`X` and `Shift+X` in tables.** `X` selects the focused row, and `Shift+X` selects a range.
  ([#435](https://github.com/gateweavehq/track/pull/435)), thanks @Theda7136
- **A read-only MCP endpoint for outside AI clients, on staging only.** `/mcp/external` offers
  only `list_workspaces`, `search_issues` and `get_issue`, pinned to one workspace chosen at
  approval, with member email addresses redacted, per-client limits and an audit row per call.
  It is off unless `EXTERNAL_MCP` is `1`, and Gateweave Cloud keeps it off. Its approval, token,
  refresh and audit paths were hardened before it can leave staging, and
  `scripts/external-grant-cleanup.mjs` revokes older grants stored without its exact address.
  ([#427](https://github.com/gateweavehq/track/pull/427),
  [#428](https://github.com/gateweavehq/track/pull/428),
  [#434](https://github.com/gateweavehq/track/pull/434),
  [#441](https://github.com/gateweavehq/track/pull/441),
  [#442](https://github.com/gateweavehq/track/pull/442),
  [#447](https://github.com/gateweavehq/track/pull/447),
  [#454](https://github.com/gateweavehq/track/pull/454),
  [#457](https://github.com/gateweavehq/track/pull/457),
  [#458](https://github.com/gateweavehq/track/pull/458),
  [#460](https://github.com/gateweavehq/track/pull/460),
  [#462](https://github.com/gateweavehq/track/pull/462),
  [#465](https://github.com/gateweavehq/track/pull/465),
  [#470](https://github.com/gateweavehq/track/pull/470))
- **A pilot of MCP client metadata documents.** An operator can approve exact Client ID Metadata
  Document URLs next to dynamic client registration. It is off unless `MCP_CIMD_CLIENT_IDS` and a
  private `MCP_CIMD_TRANSPORT` binding are both set, and the consent page shows the client's host.
  ([#426](https://github.com/gateweavehq/track/pull/426))
- **Docs:** automation recipes and n8n, Zapier and Make workflow templates
  ([#422](https://github.com/gateweavehq/track/pull/422)), where D1 and workspace sync serve
  reads and what to measure before trying read replicas
  ([#421](https://github.com/gateweavehq/track/pull/421)), and a link to the sponsors page
  ([#439](https://github.com/gateweavehq/track/pull/439)).

### Changed

- **Opening a large workspace no longer holds up its writes.** The first snapshot is taken in one
  storage transaction and streamed to the browser, so writes continue while it is read. A second
  device of the same member may see a short retry while a large snapshot is still being read.
  ([#424](https://github.com/gateweavehq/track/pull/424))
- **Claiming an issue rechecks your pull requests.** After a successful `/claim`, the claimant's
  open pull requests that mention the issue are checked again at once, not at the nightly
  sweep, and the bot explains a `/claim` written with extra text or on a pull request.
  ([#437](https://github.com/gateweavehq/track/pull/437))
- **Dependencies:** Better Auth 1.7.29, TanStack Start 1.170 and 14 other updates.
  ([#445](https://github.com/gateweavehq/track/pull/445))

### Fixed

- **Suggested team keys keep accented letters.** "Ürün" now suggests `URU` instead of `RN`, and
  "Öğrenci İşleri" `OI`. ([#438](https://github.com/gateweavehq/track/pull/438)), thanks
  @victorvlr
- **Keyboard shortcut labels and the sidebar's team key have enough contrast**, and the sign-in
  page and issue list are checked with axe on every pull request.
  ([#416](https://github.com/gateweavehq/track/pull/416)), thanks @Theda7136
- **An offline attachment notice no longer covers the Comment button.**
  ([#419](https://github.com/gateweavehq/track/pull/419))
- **`pnpm doctor` reads common `.dev.vars` syntax correctly** and checks the Turnstile setup.
  ([#459](https://github.com/gateweavehq/track/pull/459))

### Security

- **Webhook signing secrets can be sealed at rest.** With `SECRETS_KEY` set, each workspace's
  database keeps a webhook's signing secret sealed with AES-GCM and only its first characters for
  display. Plaintext rows are sealed when the workspace wakes. Without the key nothing
  changes. ([#467](https://github.com/gateweavehq/track/pull/467))
- **Password reset links carry their token in the fragment.** The email links to
  `/reset-password#<token>`, which the browser never sends to the server, and a page with two
  links in turn submits and shows the answer for the one it shows now. Older `?token=` links work
  until they expire. ([#418](https://github.com/gateweavehq/track/pull/418),
  [#448](https://github.com/gateweavehq/track/pull/448),
  [#450](https://github.com/gateweavehq/track/pull/450),
  [#456](https://github.com/gateweavehq/track/pull/456))
- **Invitation links carry their id in the fragment.** New links are `/invite#<id>`; the id is
  kept in the browser through sign-in, sign-up and email verification, one handoff per
  invitation, and never sent in a URL. Older `/invite/<id>` links work until they expire.
  ([#423](https://github.com/gateweavehq/track/pull/423),
  [#451](https://github.com/gateweavehq/track/pull/451),
  [#461](https://github.com/gateweavehq/track/pull/461))
- **MCP credentials are bound to their approval.** A token names the approval it was issued
  under, so taking an approval back and approving the same client again ends the old token.
  ([#401](https://github.com/gateweavehq/track/pull/401))
- **Agent upload addresses are checked again when used.** The upload token travels in an
  `X-Track-Upload` header instead of the URL, and an upload is refused once the asking agent key
  or grant is gone. Addresses handed out before the update stop working; they last ten minutes.
  ([#395](https://github.com/gateweavehq/track/pull/395),
  [#400](https://github.com/gateweavehq/track/pull/400))
- **Turnstile's published test keys cannot run in production.** Any deployment whose
  `GATEWEAVE_ENVIRONMENT` is not `local` or `staging`, including one where it is unset, refuses
  every request while a test key is set, and the deploy script refuses a test key it can see in
  `wrangler.jsonc`. ([#420](https://github.com/gateweavehq/track/pull/420),
  [#455](https://github.com/gateweavehq/track/pull/455))
- **Patched `ws` and `cross-spawn`** for two dependency advisories.
  ([#444](https://github.com/gateweavehq/track/pull/444))

### If you run your own

- **The protocol goes from 31 to 33.** Open tabs reload and sync again. Unsent changes survive
  and are sent after the reload.
- **Four workspace migrations** run on their own when each workspace wakes:
  - `0043_rules`: the `rules` and `rule_logs` tables.
  - `0044_agent_issue_edits`: the journal of agents' direct edits that an undo reads.
  - `0045_activity_undo`: an `undo` column on activities.
  - `0046_webhook-secret-start`: a `secret_start` column on webhooks, filled from each secret.
- **Three D1 migrations.** `pnpm run deploy` applies them before the new code goes live:
  - `0018_tired_sandman`: the `machine_client` table of machine readers.
  - `0019_external-mcp-audit`: the `external_mcp_audit` table and its indexes.
  - `0020_external-mcp-audit-prune-index`: an index on `external_mcp_audit` by time.
- **Check your Turnstile keys before you update.** If `TURNSTILE_SITE_KEY` or
  `TURNSTILE_SECRET_KEY` is one of Cloudflare's published test keys, this version refuses every
  request. Put a real widget's keys there, or remove both, which closes the request forms.
- **Set `SECRETS_KEY`** (optional; `openssl rand -base64 32`, as a secret) so webhook signing
  secrets are sealed in each workspace's database. Keep a replaced key as `SECRETS_KEY_PREVIOUS`
  until workspaces have woken and been sealed again. Without `SECRETS_KEY`, Track keeps the
  previous plaintext-at-rest behavior. Secrets stored before this change remain in older backups,
  so rotate webhook secrets if those backups are not trusted. Keep the key: if it is lost or
  removed, sealed secrets cannot be opened, and each webhook needs a new secret.
- **New optional settings**, all off when unset:
  - `ID_ISSUER`: Gateweave ID's issuer; turns on machine readers, with `BETTER_AUTH_URL`.
  - `MCP_CIMD_CLIENT_IDS`, `MCP_CIMD_ADVERTISE` and the `MCP_CIMD_TRANSPORT` binding: the client
    metadata pilot. See `docs/self-hosting.md`.
  - `EXTERNAL_MCP`: `1` serves `/mcp/external`. Leave it unset outside staging.
  - `GATEWEAVE_ENVIRONMENT`: `local` and `staging` allow Turnstile's test keys; anything else,
    including unset, is production. Leave it unset on your own deployment.
- **The `/mcp/external` grant cleanup** matters only before you turn `EXTERNAL_MCP` on. Review
  the dry run of `scripts/external-grant-cleanup.mjs` first, then run it again with
  `--execute --confirm <env>`. See `docs/mcp.md`.
- **Rolling back to 0.51.1** works for the database, since it ignores the new tables and columns,
  but rules stop firing and the undo goes away. Once `SECRETS_KEY` has sealed a workspace's
  webhook secrets, 0.51.1 signs deliveries with the sealed text and receivers refuse them; roll
  forward instead, or give each webhook a new secret after rolling back.

## [0.51.1] - 2026-11-27

This release adds docs: a quickstart, an MCP reference page and three recipes for working Track
from an AI agent, and the contributing guide links the community rules. There is no sync protocol
change (it stays at 31), and there are no workspace migrations.

### Added

- **A quickstart.** `docs/quickstart.md` takes a fresh clone to Track on your own Cloudflare
  account, at a workers.dev address, with a first issue in a workspace. `README.md` and
  `docs/self-hosting.md` link to it. ([#391](https://github.com/gateweavehq/track/pull/391))
- **An MCP reference page.** `docs/mcp.md` says how to connect to Track's MCP server and lists
  every tool the server offers, in a table.
  - **The table** is made from the server's own tool list. A test fails when the page differs
    from that list, and `pnpm docs:mcp` rewrites the table.
  - **The Worker** is unchanged. The new code is imported by a test and a script, not by the app.
  - **The README** links to the page.

  ([#389](https://github.com/gateweavehq/track/pull/389))
- **Three recipes for working Track from an AI agent.** Each is a task with one prompt to paste
  into a connected agent, and says how far it has been checked. `docs/mcp.md` links to them.
  - **`docs/recipes/notes-to-issues.md`** has an agent read meeting notes, show the issues it
    would create, and create them once you say yes.
  - **`docs/recipes/project-update.md`** has an agent read a project's last week from the board
    and post a new update with a health.
  - **`docs/recipes/triage-intake.md`** has an agent read each request waiting in a team's
    intake and suggest accepting or declining it.

  ([#390](https://github.com/gateweavehq/track/pull/390))

### Changed

- **The contributing guide links the community rules.** `CONTRIBUTING.md` asks you to claim an
  issue before you start, and says to comment `/claim` on an issue labelled `together`. Its
  agents section, now "Contributing with agents", links the
  [community rules](https://docs.gateweave.com/community-rules/). The pull request template
  gains an "Agents" heading for disclosure. ([#388](https://github.com/gateweavehq/track/pull/388))

### If you run your own

No migration, variable or secret. Deploy as usual.

## [0.51.0] - 2026-11-26

Agents can attach screenshots and videos to issues over MCP, an issue can gather hidden positions
that are revealed together, and an alert's issue goes to a workspace owner when it reopens a
second time in a week while an agent has it. There is no sync protocol change, and there are two
workspace migrations.

### Added

- **Agents attach files over MCP.** A new `attach_file` tool gives an agent a one-time upload
  address, so a screenshot or video it made shows in the issue it belongs to.
  - **How it goes:** the agent asks `attach_file` with the workspace and the file's name, type
    and size. It PUTs the file to the returned address within ten minutes, then posts the
    returned Markdown in a description or a comment.
  - **What people see:** an image shows in place. A video, audio or any other file shows as a
    link, which opens in a tab of its own; there is no inline player.
  - **Limits:** each address takes one file, once, up to the usual 25 MB and the workspace's
    storage quota. An expired or altered address is refused, and so is a member who has left the
    workspace since asking.

  ([#386](https://github.com/gateweavehq/track/pull/386))
- **Panels: independent positions, revealed together.** An owner or admin asks up to five people
  or agents for one written position each on an issue, through three new MCP tools:
  `open_panel`, `submit_position` and `get_panel`.
  - **Hidden until the reveal:** each seat sees only its own text and who has submitted, and an
    owner or admin sees only who has submitted. No issue, comment, search result or webhook holds a
    position before then.
  - **The reveal** comes when the last seat submits or the deadline passes, up to 30 days out.
    Track posts every position at once as comments under aliases (Position A, B, …), with a
    summary naming the seats that did not submit. Track never says who wrote which position,
    but when few seats submit, knowing who submitted can give it away.
  - **Limits:** one position per seat, and at most three open panels per workspace.

  ([#380](https://github.com/gateweavehq/track/pull/380))

### Changed

- **An alert's issue goes to an owner after its second reopen in a week under an agent.** The
  reopen cap was per day, so a loop of an agent's fix and the signal reopening could run for ever.
  - **Now:** when a connected product reopens an alert's issue for the second time in seven days
    while an agent is assigned, Track takes the agent off and assigns a workspace owner, with
    one comment naming both attempts. The owner's inbox gets it as any assignment.
  - **Assigning someone else** to the issue starts the count again. With no active owner, or no
    agent assigned, nothing changes.

  ([#381](https://github.com/gateweavehq/track/pull/381))

### If you run your own

- **The protocol stays at 31.** Open tabs keep their copy.
- **Two workspace migrations** (`0041` and `0042`) run on their own when each workspace wakes.
  They add the reopen count to signals and the tables that keep panels. There is no D1 migration.
- **Nothing to set.** Upload addresses are signed with your existing `BETTER_AUTH_SECRET` and the
  files go to the existing `FILES` bucket. Without a `FILES` bucket, `attach_file` answers that
  this Track keeps no files.
- **Rolling back to 0.50.0** works, since it ignores the new columns and tables. The three panel
  tools and `attach_file` go away, and an open panel is not revealed until you update again.

## [0.50.0] - 2026-11-25

The Runs page filters by repository, and its rows fit narrow screens. The sync protocol goes to
31, and there are two workspace migrations.

### Added

- **A repository filter on the Runs page.** A runner's attempt now carries the repository its
  approval names, so the page can answer "what is running in `acme/site`".
  - **The filter** sits beside the executor filter and offers the repositories of the runs on the
    page. It is kept in the address (`?repository=owner/name`), and it works together with the
    executor filter. With nothing under the chosen filters, the page says so and offers all runs.
  - **Each row** names its repository.
  - **Where it comes from:** a claim copies the repository from its approval, and a report cannot
    change it. Attempts claimed before this get theirs from their approval. A run that a product
    reports through `/api/events` has no repository, and the filter leaves it out.
  - **Export:** the repository travels with a JSON export. A run in the file that has a repository
    needs its attempt number to restore, and a file from before this has neither.

  ([#378](https://github.com/gateweavehq/track/pull/378))

### Fixed

- **A run's progress no longer shrinks to an ellipsis on a narrow screen.** At about 930px, a row
  showed "Running p…" beside the issue's title. The progress now takes a line of its own and
  wraps there. ([#378](https://github.com/gateweavehq/track/pull/378))

### If you run your own

- **The protocol goes from 30 to 31.** Open tabs reload and sync again.
- **Two workspace migrations** (`0039` and `0040`) run on their own when each workspace wakes.
  They add the repository to signals and fill it in for attempts claimed before.
- **Rolling back to 0.49.0** works, since it ignores the new column. Attempts claimed meanwhile
  have no repository after you update again, so the filter leaves them out.

## [0.49.0] - 2026-11-25

A Runs page shows what is running, what is waiting and what failed across the workspace, so
"why is it waiting, and where is the work" answers in one place. There is no protocol or
migration change.

### Added

- **A Runs page** (`/<workspace>/runs`), in the sidebar and as "Go to Runs" in the command
  palette. It lists the workspace's runs in three groups, newest report first:
  - **Running** and **Queued**;
  - **Recently failed**, for a week after a run fails.

  Passed and cancelled runs leave the page when they end, and their issue's Runs card keeps them.
  A run that names no issue stays out.
  - **Each row** shows the run's state, the attempt's number or the run's key, its executor and
    agent, a link to its issue, its last progress or what it waits for, its timing and its link.
    The last contact keeps aging while a run is live.
  - **An executor filter** (Hosted, Local runner or Cloud) is kept in the address. It offers the
    executors of the runs on the page. With none of the chosen executor's runs, the page says so
    and offers all executors.

  ([#376](https://github.com/gateweavehq/track/pull/376))

### If you run your own

- **Nothing to do.** There is no protocol, migration or setting change. Rolling back to 0.48.0
  only takes the page away.

## [0.48.0] - 2026-11-25

An owner or admin can now approve an agent's assignment for its runner on the issue page,
instead of posting to the work-run gateway by hand. There is no protocol or migration change.

### Added

- **A Runner row on the issue page.** Owners and admins see it under Assignee when the issue is
  assigned to an agent member. It is hidden on the demo, where work runs are off.
  - **Reading it:** the row says whether the current assignment is approved, such as
    "Cloud · acme/site" or "Not approved". Opened, an approval shows its repository, executor,
    reporting source and how its last attempt went. The row asks Track again each time it opens.
  - **Approving:** a short form takes the repository as `owner/repo`, one of the team's Agents
    sources and the executor, Local runner or Cloud. A refusal from Track stays in the form, and
    with no Agents source for the team, the row points to Settings → Sources.
  - **Reassigning** the issue starts a new assignment, which reads as not approved.

  ([#374](https://github.com/gateweavehq/track/pull/374))
- **`POST /api/work-runs/approval`** reads an issue's current approval: its repository,
  `sourceId`, executor and latest attempt, or `404` when the assignment has none. It takes an
  owner or admin's session from Track's own origin, as `register` does.
  ([#374](https://github.com/gateweavehq/track/pull/374))

### If you run your own

- **Nothing to do.** There is no protocol, migration or setting change, and rolling back to
  0.47.1 only takes the row and the lookup away.

## [0.47.1] - 2026-11-25

Two fixes from the first runner pilot. The sync protocol goes to 30, and there are two workspace
migrations.

### Fixed

- **The Runs card names a runner's attempt by its number.**
  - **Before:** an approved assignment's attempt went by its ID, so an issue's attempts read as
    long strings that were hard to tell apart.
  - **Now:** the card reads "Attempt 2". The ID stays in the row's tooltip, for runner logs and
    for reconciling. A run a product reports still goes by its key.
  - **Export:** the number travels with a JSON export. A file from before this has none, and
    restores as before.

  ([#372](https://github.com/gateweavehq/track/pull/372))
- **Reconciling an attempt that has already ended answers `409`.** It answered `404`, as if Track
  had never issued the attempt. It now says "This attempt has already ended", as a report after
  the end does. An attempt Track never issued still gets `404`.
  ([#372](https://github.com/gateweavehq/track/pull/372))

### If you run your own

- **The protocol goes from 29 to 30.** Open tabs reload and sync again.
- **Two workspace migrations** (`0037` and `0038`) run on their own when each workspace wakes.
  They add the attempt number to signals and fill it in for attempts claimed before.
- **Rolling back to 0.47.0** works, since it ignores the new column. Attempts claimed meanwhile
  keep going by their ID after you update again.

## [0.47.0] - 2026-11-25

An issue now shows the runs that agents and runners report on it, beside its pull requests. A
runner can report one approved assignment through a scoped handle instead of its agent key. The
sync protocol goes to 29. There is one D1 migration and three workspace migrations.

### Added

- **Runs, reported beside alerts.** A connected product reports long-running work to
  `POST /api/events` with `kind: "run"` on its existing source key. A run goes `queued`, then
  `running`, then `passed`, `failed` or `cancelled`. It carries progress, the executor, the
  agent's name, a wait reason and detail, its start and end, and when it was last heard from.
  - **It never touches the issue.** A run names its issue by key and binds to it once. It never
    files, comments on or moves an issue. A report Track cannot bind is answered with the reason
    and writes nothing.
  - **Keys:** alerts and runs have separate key spaces, so an alert and a run can share a key.
  - **Retention:** a finished run leaves the replica after 30 days. A source keeps at most 200
    unfinished runs.
  - **Budgets:** runs count against the source's write budget and rate limit, but not its issue
    limits.
  - **Export:** runs travel with a JSON export. An older file restores its signals as alerts.

  ([#364](https://github.com/gateweavehq/track/pull/364))
- **A Runs card on the issue page**, beside Pull requests. For each run it shows:
  - its state, its executor (Hosted, Local runner or Cloud) and its agent;
  - what it last said, and while it waits, what would unblock it;
  - when it started and ended, and when it was last heard from, so a stale live run reads as
    stale;
  - the link it reported.

  Live runs and the latest finished one show, and older ones fold under "N earlier runs".
  ([#365](https://github.com/gateweavehq/track/pull/365))
- **Scoped runner reports** (`/api/work-runs/`):
  - **Register:** an owner or admin approves one assignment of an issue to a runner, for one
    GitHub repository and one Agents reporting source of the issue's team. It takes a session
    from Track's own origin, and a repeated approval returns the same request.
  - **Find and claim:** the runner uses its agent key. Track admits one active attempt per issue
    and answers with a `gwh_` report token. It keeps only the token's hash. A replayed claim gets
    the same token back, so the runner never has to store it.
  - **Report:** each report has an increasing sequence. A repeat or an older sequence changes
    nothing, and a finished attempt stays finished. A report can't change the issue, workspace or
    repository, and its link must come from the source's approved origins. The attempt shows on
    the Runs card.
  - **Reconcile:** an admin records the verified outcome of an interrupted attempt, so the runner
    can claim a retry.

  The endpoints are off in the demo.
  ([#369](https://github.com/gateweavehq/track/pull/369))
- **Executors for scoped work.** A registration names who may claim it: `local-runner` (the
  default) or `cloud`, for a launcher that runs the job in a cloud sandbox. A claim from another
  executor is refused with `409`, so cloud work never quietly runs on the local host, and the Runs
  card shows the executor the work was registered for. A repeated approval can't change it.
  ([#370](https://github.com/gateweavehq/track/pull/370))

### Fixed

- **A run that could not start says why.** When a failed run never started, the Runs card now
  shows its explanation, such as the model provider setup to fix.
  ([#368](https://github.com/gateweavehq/track/pull/368))
- **A deleted workspace's data is always removed.**
  - **Before:** if destroying the workspace's object failed after its row was deleted, the
    failure was only logged, and the object, holding every issue and comment, stayed.
  - **Now:** each deletion is noted in a new `workspace_deletion` table, in the same batch as the
    row. The note stays until the object, any sealed old copy and the files are gone. The daily
    run finishes what a request left, and it also notes leftovers from before this change.

  ([#366](https://github.com/gateweavehq/track/pull/366))

### Changed

- Dependency updates. ([#367](https://github.com/gateweavehq/track/pull/367))

### If you run your own

- **The protocol goes from 28 to 29.** Open tabs reload and sync again.
- **One D1 migration** (`0017_workspace_deletion`, a new table). `pnpm run deploy` applies it
  before the new code goes live.
- **Three workspace migrations** (`0034` to `0036`) run on their own when each workspace wakes.
  They add run fields to signals, the scoped work tables, and the executor column.
- **Rolling back to 0.46.0:** workspace migrations do not run backwards, and 0.46.0 knows nothing
  of runs. Roll forward instead.

## [0.46.0] - 2026-11-20

A JSON export now carries each team's connected sources and their signals. A product's findings
stay tied to their issues when a workspace moves, and its next report no longer files duplicates.
There is no migration and no change to the sync protocol.

### Added

- **Sources and signals travel with a JSON export.** The file gains each selected team's source
  settings and signals. It never carries a key. Any member can export, as before.
  - **On import:** after the issues are saved, an owner or admin's import restores each source,
    paused and with no key, and binds its signals to the imported issues. Make a key and resume
    the source in Settings › Sources, and give the product the new key in place of its old one; it
    then carries on against the same issues.
  - **What binds:** a signal binds only to an issue that is in the file and in its source's team,
    and that has no signal yet. Ids repeated in the file bind nothing, and the import says how
    many signals it dropped and why.
  - **Repeating it is safe:** importing the same file again changes nothing that is already there.
    If an issue's create didn't land, its source waits, and importing the same file again restores
    it.
  - **Limits:** each source restores at most 2,000 signals, and an import adds signals only while
    the workspace holds at most 8 MiB of them. A signal never comes back larger than a report could
    have made it.
  - **Order after a move:** Track orders a product's events by the time each one carries. An event
    dated before the export gets the signal's current state back, even from a clock up to five
    minutes fast. One dated more than five minutes after the export applies. Within those five
    minutes the two can't be told apart, so an event dated then also gets the current state, and
    the product's next report applies.

  ([#361](https://github.com/gateweavehq/track/pull/361))

### Changed

- **Issue webhooks** find a source's signal by its issue, so an imported issue's payload carries
  its signal too.

### If you run your own

- **Just update.** Open tabs keep working: the protocol stays at 28, and there is no D1 or
  workspace migration.
- **Older files and older copies.** A file exported before 0.46.0 has no sources and imports as
  before. A Track older than 0.46.0 ignores the sources in a newer file.

## [0.45.0] - 2026-11-20

A product can now be connected as a source with one approval, instead of a key copied by hand.
There is no migration and no change to the sync protocol.

### Added

- **Connecting a source by approval.** A product such as Gateweave Guard sends an owner or admin to
  `/connect/source`. They choose the workspace and the team, then choose **Allow**.
  - **The key:** Track makes the source and its key. It hands the key to the product once, through
    a one-time code bound to the product's PKCE verifier (`POST /api/connect/exchange`). Nobody
    sees or copies the key.
  - **Taking it back:** for three days the product can undo the connection
    (`POST /api/connect/undo`). Track removes the source only if it has done nothing in the
    workspace and nobody has changed its keys: an admin's new key or revocation keeps it.
  - **Interruptions:** every step survives a crash or a slow request, and the daily run finishes
    what one left half done.

  ([#359](https://github.com/gateweavehq/track/pull/359))

### Changed

- **Retry for a sealed source.** An event sent to a source while it is being taken back gets `503`
  with `Retry-After: 60`, where it got `404`, so the product sends it again.
- **Expired one-time values.** Expired password-reset tokens, sign-in states and authorization
  codes are now deleted only by the daily run. Each is still refused once it has expired.

### Fixed

- **The query on `/connect/agent`** is now read exactly as the browser sent it. A repeated `name`
  got through, and a state such as `1e3` came back as `1000`.

### If you run your own

- **Just update.** Open tabs keep working: the protocol stays at 28, and there is no D1 or
  workspace migration.
- **Nothing changes until a product asks to connect.** Guard 0.6.0 or later offers the button when
  its Track is 0.45.0 or later; older products still take a pasted key.
- **Rolling back to 0.44.0 or earlier:** first stop new connections and let unfinished ones finish,
  then delete the `track-connect:` verification rows. "Connecting a source in one step" in
  `docs/architecture.md` gives the steps.

## [0.44.0] - 2026-11-20

Products that find things, such as Gateweave Guard, can now report them straight into Track, which
files, closes and reopens issues from what they send. This release adds a D1 migration and one in
each workspace, and changes the sync protocol, so open tabs reload their local copy; unsent edits
are kept.

### Added

- **Sources.** An owner or admin makes a source in Settings, Sources, for a product that reports
  findings, and gives it a key (`gws_…`). The product posts each finding's state to `/api/events`:
  open, cleared or dismissed, with a severity. Track keeps one signal per finding, and:
  - files an issue in the source's team once an open signal reaches the source's lowest severity
    (high unless you choose), marked as reported by a connected product, not a member;
  - assigns it to an agent member, if the source names one;
  - raises its priority when the severity rises;
  - completes it when the signal is cleared, or cancels it when the finding is dismissed, if the
    source says so, and only while nobody has started it;
  - reopens it with a comment when the signal comes back.

  Events are ordered by when the product saw them, so one that arrives late changes nothing, and
  a repeat is a no-op. Limits hold per source: 60 calls a minute, 300 writes and 30 issues a day,
  and 500 live signals; a source that reaches one gets a single notice issue that day. A source
  can be paused, hold two keys at once while you rotate them, and be deleted, which keeps its
  issues. A key you take back is refused at once, even by an event already on its way.
  ([#354](https://github.com/gateweavehq/track/pull/354))

### If you run your own

- **Update, and reload open tabs.** The protocol version rises from 27 to 28. A tab on 0.40.0 or
  later keeps its unsent edits across the reload.
- `pnpm run deploy` applies the D1 migration (`0016_source_key`). Each workspace adds its sources
  and signals when it next wakes.
- Nothing else changes until an admin makes a source. A product that reports needs Track's
  address and a source key; Sources in `docs/architecture.md` describes what it sends and how
  Track answers.

## [0.43.0] - 2026-11-20

A pull request can now be one part of a larger issue without closing it, and a deployment that
moved its workspaces into a jurisdiction no longer keeps the old copies. There is no migration
in this release, and the sync protocol is unchanged.

### Added

- **"Part of KEY" links an issue without closing it.** Write `Part of ENG-12` in a pull
  request's title or description, or in a commit message, and the issue is linked and moves
  with the pull request, but merging leaves it open, whatever the branch name or a closing word
  says. Use it for each slice of a larger issue; the last one can still close it. ([#348](https://github.com/gateweavehq/track/pull/348))

### Changed

- **A moved workspace's old copy is deleted a week after the move.** When
  `DURABLE_OBJECT_JURISDICTION` moves a workspace, its old Durable Object is sealed at once, as
  before; from seven days after the move the daily run now deletes what it held, keeping only
  the seal, so data you moved into a jurisdiction no longer stays outside it. Each run deletes
  up to three copies, picked at random; the rest wait for a later run. A workspace isn't moved
  again until its old copy is gone. ([#350](https://github.com/gateweavehq/track/pull/350))

### Fixed

- **An invitation page recovers from a network error.** Accepting or declining an invitation,
  or switching account from it, while the request couldn't reach the server left the buttons
  disabled; they come back now, with an error you can retry from. ([#349](https://github.com/gateweavehq/track/pull/349))

### If you run your own

- **Update.** Nothing else to do: no migration, variable or secret. If you moved workspaces
  into a jurisdiction more than a week ago, the first daily run after the update starts
  deleting their sealed old copies.

## [0.42.0] - 2026-11-19

A reply an AI agent drafted now says so when it reaches the person who asked. There is no
migration in this release, and the sync protocol is unchanged.

### Added

- **A declined request's reply says when an AI agent drafted it.** When a team member accepts
  an agent's proposal to decline a request, the reply ends with "Drafted by an AI agent (name)
  and approved by a team member.", in the issue's comment and in the email to the person who
  asked. This supports the transparency rules of the EU AI Act, Article 50. Only an accepted
  proposal adds the line; a reply a person writes is posted as written. The agent's name can
  form no link or mention, and a draft that is too long is shortened, never the line. ([#346](https://github.com/gateweavehq/track/pull/346))

### Changed

- **Inbox emails and push notifications name an agent as "name (agent)"**, also after the
  agent has left the workspace. Webhooks already say `actor.type: "agent"` for an agent's own
  writes; for an accepted reply the actor is the person who accepted it. ([#346](https://github.com/gateweavehq/track/pull/346))

### If you run your own

- **Update.** Nothing else to do: no migration, variable or secret.

## [0.41.0] - 2026-11-18

Track's MCP server is easier for an agent to use: a mistyped field is refused instead of ignored,
writes answer briefly, and a caller can edit its own comment. This release changes the sync
protocol, so open tabs reload their local copy; unsent edits are kept. There is no server
migration.

### Added

- **`update_comment` over MCP.** A caller can change its own comment. The previous text stays in
  the issue's history, where everyone who can see the issue can read it, also after the comment
  is deleted: a secret pasted by mistake must be rotated, not edited away. Edits made one after
  another by the same author are one history entry.
  ([#338](https://github.com/gateweavehq/track/pull/338))
- **Search matches the dotless ı with i**, in the app and over MCP.
  ([#338](https://github.com/gateweavehq/track/pull/338))

### Changed

- **MCP tools refuse a field they do not know.** The answer names the field and lists the ones
  the tool accepts. Before, such a field was dropped silently, so a search sent as `query`
  instead of `text` answered with an unfiltered list. A client that sends extra arguments will
  now get an error. ([#338](https://github.com/gateweavehq/track/pull/338))
- **`create_issue` and `update_issue` answer briefly**: the issue's key, title, status,
  priority, assignee, labels, project, URL, when it changed and who made it. Pass
  `include: ["description"]` to get the description back as well; `get_issue` is unchanged.
  ([#338](https://github.com/gateweavehq/track/pull/338))
- **A token that fails is answered alike** whether it was never valid, has expired or was taken
  back, so nothing outside can tell which.
  ([#337](https://github.com/gateweavehq/track/pull/337))

### If you run your own

- **Update, and reload open tabs.** The protocol version rises from 26 to 27. A tab on 0.40.0 or
  later keeps its unsent edits across the reload; a tab on an older build does not, so if people
  may have tabs open from before 0.40.0 with work made offline, have them go online and wait for
  "Live" before you update.
- Better Auth is on 1.7.25, with Vite, Wrangler and the other tools on their current versions.
  ([#337](https://github.com/gateweavehq/track/pull/337))

## [0.40.1] - 2026-11-18

Unsent edits are also kept when the stored layout changes, and a change that cannot be kept is
never dropped without a word. There is no server migration, and nothing changes on a device until
the next upgrade of its local copy.

### Fixed

- **Unsent edits survive an upgrade of the stored layout too.** 0.40.0 kept them across a protocol
  upgrade; an upgrade that changed the layout still discarded them. Both keep them now, in order
  and with their ids, so an edit the server had already taken is not applied twice.
  ([#332](https://github.com/gateweavehq/track/pull/332))
- **A stored edit that cannot be read is reported, not dropped.** Track removes it, names it in a
  notice, and sends the rest in order. An edit from an older version that no longer fits is handled
  the same way instead of breaking the page.
  ([#332](https://github.com/gateweavehq/track/pull/332))
- **A local copy that cannot be read at all says so.** Track leaves it untouched, shows what it
  can, and offers to discard it, naming the unsent changes that would be lost. If another tab of
  the workspace holds the copy, it says to close that tab, and waiting can be stopped.
  ([#332](https://github.com/gateweavehq/track/pull/332))
- **A tab on an older build** finishes its queued writes and closes when a newer build upgrades
  the local copy. A tab still on a build from before 0.40.0 cannot do this: reload open tabs after
  updating. ([#332](https://github.com/gateweavehq/track/pull/332))

### If you run your own

- **Update, and reload open tabs.**

## [0.40.0] - 2026-11-18

Workspace members can connect their own AI assistants to Track through MCP without asking an admin
for an agent key. Offline edits survive a protocol-only upgrade. There is no server migration.

### Added

- **Personal MCP setup in Settings > Agents.** Every member can copy the workspace's MCP endpoint
  and a setup prompt that uses browser-based OAuth, discovers workspaces and teams, and keeps
  passwords and agent keys out of chat. Unattended automation still uses a separate agent member.
  ([#333](https://github.com/gateweavehq/track/pull/333))

### Fixed

- **Unsent offline edits survive a protocol-only upgrade.** Track keeps pending mutations and the
  client id while it rebuilds the local entity stores and resynchronizes. An upgrade that changes
  the stored layout still recreates all stores; a mutation the new server cannot accept is shown
  as rejected instead of being dropped silently.
  ([#331](https://github.com/gateweavehq/track/pull/331))

### Changed

- **The roadmap now puts shipped features under Done.** This changes documentation only.
  ([#334](https://github.com/gateweavehq/track/pull/334))

### If you run your own

- **Update.** No D1 or Durable Object migration is required. A client may rebuild its local
  entity stores and resynchronize after the upgrade while retaining pending edits.

## [0.39.7] - 2026-11-18

Signing in through a provider: a return that fails comes back to Track's own page, and a sign-in
may take ten minutes. There is no migration in this release.

### Fixed

- **A failed return from the sign-in provider lands on Track's sign-in page.** It used to show
  the authentication library's bare error page. The page now says what happened in a sentence of
  Track's own, chosen from a fixed list; nothing from the link is shown. ([#327])
- **A sign-in through a provider may take ten minutes.** After five, the return was refused, so
  anyone who signed up at the provider with an emailed code or reset a password on the way had to
  start again. The check itself is unchanged: the return must come to the browser that started,
  once. ([#327])
- **`/settings/account` opened signed out** remembers where you were headed. ([#327])
- **The path to go to after signing in** is refused when its dot segments resolve to another
  site (`/.//example.com`). Nothing followed such a path before, because the router and the
  authentication library refuse it too. ([#329])

### If you run your own

- **Update.**

## [0.39.6] - 2026-11-16

A guard that cannot read the session now refuses. There is no migration in this release.

### Fixed

- **A guard that cannot read the session refuses.** The guards on listing a workspace's
  invitations and on counting password tries decide by the caller's session. When a session
  cookie is present and the session cannot be read, they now refuse the request instead of
  leaving the decision to the endpoint. Nothing changes when the database answers. ([#324])

### If you run your own

- **Update.**

## [0.39.5] - 2026-11-16

Puts back a guard that v0.39.4 dropped by mistake. There is no migration in this release.

### Fixed

- **A server function's request from another origin is refused again.** The framework refuses
  such a request unless the browser says it comes from the app's own origin. v0.39.4 added a file
  that replaced the framework's default without listing that guard, so for some hours it did not
  run. The session cookie is `SameSite=Lax`, which browsers keep off another site's `POST`
  requests, and everything that changes something is a `POST`, so a page on an unrelated site
  could not act as a signed-in person in such a browser. A page on another host of the same site (another
  subdomain of the deployment's domain) could have, for the settings a workspace's pages change:
  webhooks, the GitHub connection, notification settings, a guided team. Issues and everything
  that syncs go through the sync gateway, which checks the origin itself and was not affected.
  ([#322])

### If you run your own

- **If you run v0.39.4, update.**

## [0.39.4] - 2026-11-16

A database read that fails in passing is asked again instead of becoming an error, and a query
that fails for good no longer shows or logs its values. There is no migration in this release.

### Fixed

- **An error because one database read failed.** When a single read from D1 failed, a page, a
  sync connection or an MCP call was an error although asking again would have worked. A plain
  read (one `SELECT` statement) that fails with one of the errors Cloudflare documents as passing
  is now sent up to three times, a moment apart. Everything else is sent once, as before: writes,
  several statements in one, and any other error. ([#320])
- **A failed database query no longer carries its values.** When a query failed for good, the
  error held the statement and its values. A failed read of a session was logged with the
  session's token among them, and a failed read for a page showed them on the error page. The
  token alone does not sign anyone in: the cookie also carries a signature made with the
  server's secret. A failure now carries a reference only. The log has the kind of failure and
  the statement without its values under the same reference, and the page shows a plain sentence
  with it. To see whether a server ever logged one, search its logs for `Failed query:`.
  ([#320])

### If you run your own

- **Nothing to do.** If a page shows a reference, the line with the same reference in the
  Worker's logs says what failed.

## [0.39.3] - 2026-11-15

An invitation's buttons no longer do nothing when pressed early. There is no migration in this
release.

### Fixed

- **Joining by an invitation on a slow connection.** Join, Decline and Switch account on the
  invitation page, and "Email me a link", work only once the page's script has run, but they
  looked ready before that. Pressed then, they did nothing and said nothing, and the person
  stayed on the invitation. They are now disabled until the page is ready, as the buttons on the
  sign-in page already were. ([#316])

### If you run your own

- **Nothing to do.**

## [0.39.2] - 2026-11-15

The public demo shows what an agent member's work looks like. There is no migration in this
release, and nothing changes outside the demo.

### Changed

- **The demo has an agent member and one issue that shows its work.** A sandbox now comes with
  an agent member, Coder, and a sample issue it was assigned: its two comments, the status it
  moved, and one change it proposed, which the visitor can accept or dismiss. No agent runs in
  the demo, and the issue says so itself and links the recording of a real run. The welcome card
  points to it. ([#314])
- **The README links the questions page and GitHub Discussions.** ([#313])

### If you run your own

- **Nothing to do.** Your copy is not a demo unless you set `TRACK_DEMO`, and `pnpm dev:seed`
  adds the same example only where `/mcp` is on.

## [0.39.1] - 2026-11-15

A connection to an agent that was started and not finished no longer leaves an agent member and
a webhook behind. There is no migration in this release.

### Fixed

- **An unfinished agent connection is taken back.** Allowing a connection on `/connect/agent`
  makes the agent member and its webhook at once, and the asking server then fetches their key
  and secret with a one-time code. When that never happened (the tab was closed, the server was
  down) or the code was refused, both stayed in the workspace for an admin to find and remove.
  Track now removes them itself: at once when a code is refused, and otherwise when the next
  connection is approved or on the daily run. An agent that someone has taken over by hand in
  the meantime, by giving it another key or using its key, is left alone. The audit log says
  why an agent went. ([#310])

### Changed

- **The README opens with an agent taking an issue**: the tagline says that agents are members,
  and a frame of one real run links to its 45-second recording. ([#309], [#311])
- **The roadmap lists connecting an agent in one step under Done.** That line was written by
  the agent in the recording. ([#308])

### If you run your own

- **Nothing to do** beyond updating. If you ever go back to v0.39.0 after running this version,
  delete the rows of `verification` whose identifier starts with `track-connect:` first: this
  version keeps them for three days, and v0.39.0 would read that as how long a code is good
  for. A connection that was unfinished at that moment then keeps its agent member and webhook:
  remove those under Settings, Agents and Settings, Webhooks.

## [0.39.0] - 2026-11-15

Another server, such as Gateweave Agents, can add an agent to a workspace in one step: an owner
or admin approves it on a page in Track, and no key or secret is copied by hand. There is no
migration in this release.

### Added

- **Connect an agent in one step.** Setting up an agent by hand took seven steps across two
  products, with a key and a webhook secret copied between tabs. A server can now send an owner
  or admin to Track's new page at `/connect/agent`, which shows in large type which address is
  asking and, in words, what Allow makes: an agent member and a webhook to that address, for one
  team or all. Allow makes both or neither, and Cancel makes nothing. The asking server then
  fetches the key and the secret itself, for a one-time code that is good for a minute and a
  proof that it is the server that started, so neither is ever in a page, an address or a
  clipboard. It can also take back what was made if its own setup fails. Only an owner or admin
  can allow, the audit log records who asked, and the manual way under Settings stays.
  ([#306])

### Changed

- **The roadmap lists feature flags under Done.** ([#305])

### If you run your own

- **Nothing to do** beyond updating: no migration, and the page works without any setting. To
  have it show your own Agents server as known rather than with a warning, set `CONNECT_ORIGINS`
  to its origin, such as `https://agents.example.com`; see "Connecting agents from another server" in
  `docs/self-hosting.md`. A workspace whose address is `connect` cannot be made any more.

## [0.38.0] - 2026-11-14

A server can turn a feature on for some workspaces before everyone gets it. Nothing changes
unless a server sets that up: without it, every feature behind a flag stays as it is. There is no
migration in this release.

### Added

- **Feature flags, for a server that wants them.** A feature can now be merged before it is ready
  for everyone. `apps/web/src/lib/flags.ts` lists each flag with its default, and a server with
  a [Cloudflare Flagship](https://developers.cloudflare.com/flagship/) app bound as `FLAGS`
  decides them per workspace when the workspace opens. The answer is kept with what the browser
  remembers of the workspace, so opening it without a connection shows what it showed last. Only
  the workspace's id is sent to the flag store, and a store that fails leaves each flag at its
  default. ([#302])
- **A count beside "My issues"**, the first feature behind a flag (`my-issues-count`, off by
  default): how many open issues are assigned to you, in the sidebar. ([#302])

### Changed

- **The ecosystem document links Gateweave Guard's repository**, which is public now. ([#303])

### If you run your own

- **Nothing to do** beyond updating: no migration and no new setting. Your copy asks no outside
  service about flags and serves each default. To turn a flag on early for your own workspaces,
  see Feature flags in `docs/self-hosting.md`.

## [0.37.0] - 2026-11-14

A person can see the AI assistants they allowed to act as them through `/mcp`, and take one
back, effective at once. There is no migration in this release.

### Added

- **Assistants you allowed.** Your account page lists each app you let act as you: the name it
  gave itself, where it goes ("an app on this computer" for one on your own machine), when you
  allowed it and when it was last used. "Take back" ends its access at once: its tokens and your
  consent go, and `/mcp` checks the consent on every call, so even an access token that hasn't
  expired is refused, and the app has to ask you again. Agent members' keys are not affected;
  they are revoked in workspace settings as before. ([#300])

### Changed

- **The daily clean-up also deletes OAuth clients** that registered themselves more than a day
  ago and that nobody allowed. ([#300])

### If you run your own

- **Nothing to do** beyond updating: no migration and no new setting.

## [0.36.0] - 2026-11-14

The public demo shows what it is doing while it makes a visitor's workspace, and points to
Gateweave Cloud and self-hosting from a bar at the bottom. Only the demo changes. There is no
migration in this release.

### Changed

- **The demo opens with a progress screen.** Making a sandbox takes a few seconds, during which
  the button only said "Opening your workspace…". A screen now shows the server's real steps in
  order: the private account, Acme's people and teams, the issues, projects and cycle, and opening
  it on this device. The last step finishes when the issue list is on screen. If something
  fails, the screen says so and offers to try again. ([#297])
- **A bar at the bottom replaces the demo's banner.** It shows how long the sandbox has before it
  is deleted, and lets the visitor start over with a new sandbox. It links to Gateweave Cloud and
  to the repository and the self-hosting guide, and can be hidden for the tab. ([#297])
- **A welcome card on the first visit** suggests two things to try: opening the workspace in a
  second tab to watch changes arrive live, and editing offline. ([#297])

### If you run your own

- **Nothing to do** beyond updating. All of this appears only when `TRACK_DEMO` is `"1"`.

## [0.35.4] - 2026-11-14

Track reads email with postal-mime 4.2.1, a security release of the parser. There is no migration
in this release.

### Security

- **Parsing a crafted email could take a long time.** Track parses mail from anyone sent to a
  team's intake address, and requesters' replies. In postal-mime before 4.2.1, a deeply nested
  multipart message made boundary matching cost the nesting depth times the message size. The
  parser also read an address's domain with whitespace beside a dot differently from RFC 5322;
  Track already treats an intake email's sender as unproven, so that changed no decision here.
  ([#295])

### If you run your own

- **Nothing to do** beyond updating.

## [0.35.3] - 2026-11-13

An email to a team's intake address is filed once, even when it arrives twice, push turned off
stays off, and Gateweave Cloud's Worker runs near its databases in the EU. There is no migration
in this release.

### Changed

- **Gateweave Cloud runs its Worker near its databases.** They are in the EU, and a page from far
  away made its queries across an ocean, one after another: opening the demo took 11 seconds from
  the US. The Worker now runs near Warsaw, where they answer; static files still come from the
  nearest data center. A self-hosted copy is unchanged, and the self-hosting guide says how to do
  the same. ([#293])

### Fixed

- **An email delivered twice became two requests.** Cloudflare's Email Routing delivers mail at
  least once, so a mail it sent again after a slow or failed first try filed a second request, or a
  second comment on one, and stored its attachments twice against the workspace's file quota. The
  workspace now remembers each mail it filed, by its `Message-ID`, sender and date, for as long as
  it remembers applied changes, and takes it again without filing anything. A mail that arrives
  again after a delivery failed partway reuses the attachments already stored. A mail without a
  `Message-ID` can't be told apart from another, so it is filed each time, as before. ([#290])
- **A restart in the middle of a move ended its freeze.** While a workspace's rows are copied to
  its new place, the old object sits idle, and Cloudflare may restart it. It then took writes
  again, which the copy would miss, or the move failed at its last check. The freeze now holds
  until it lapses, ten minutes after it began. ([#292])
- **Push turned off could come back on.** Track saves this browser's push subscription again each
  time it starts. Turned off while that was under way, push was saved again, and came back on then
  or at the next start. Changes to push in a browser now run one at a time, across its tabs.
  ([#294])

### If you run your own

- **Nothing to do.** If your database is far from your team, `docs/self-hosting.md` ("Keeping
  data in one jurisdiction") now says how to run the Worker near it.

## [0.35.2] - 2026-11-13

A change kept unsent on a device for weeks no longer risks landing twice. There is no migration
in this release.

### Fixed

- **A change kept offline for over four weeks could apply twice.** The server remembers which
  changes it has applied for 30 days, so a device that sends one again after a lost confirmation
  is recognized. A device that stayed away longer could resend a change the server had already
  applied and forgotten, and a comment edit, a project rename or an archive would then land again
  over newer edits. A browser now keeps an unsent change for 29 days at most: older ones are not
  sent, and the app says they were not saved. ([#288])

### If you run your own

- **Nothing to do.**

## [0.35.1] - 2026-11-13

Opening the demo is quick again from far away. There is no migration in this release.

### Fixed

- **The demo opened slowly outside Europe.** Since 0.35.0 each sandbox lives in the EU, and its
  sample data went over one write at a time, so from the US opening a demo took about twenty
  seconds. It now goes in two calls. A guided team and its issues go in one call too, which helps a
  new workspace made far from its server's jurisdiction. ([#286])

### If you run your own

- **Nothing to do.**

## [0.35.0] - 2026-11-13

A server can now keep its workspaces in one of Cloudflare's jurisdictions, and Gateweave Cloud's
workspaces move into the EU, after its database and files. This release adds a D1 migration,
which `pnpm run deploy` applies.

### Added

- **Workspaces in one jurisdiction.** `DURABLE_OBJECT_JURISDICTION` (`eu`, `us`, `fedramp` or
  `fedramp-high`) keeps each workspace's Durable Object, which holds its issues, comments and
  members, in that jurisdiction. New workspaces are made there. The daily Cron Trigger moves the
  older ones there, three a run: each is paused for a few seconds while its rows are copied and
  checked against the original, then its clients reconnect to the new place and carry on. The old
  copy is sealed and kept until the workspace is deleted. Rate limits are counted there too.
  ([#284])

### Changed

- **Gateweave Cloud's workspaces are in the EU.** track.gateweave.com, staging and the demo set
  `DURABLE_OBJECT_JURISDICTION` to `eu`. The demo's list of sandboxes moved to a database in the
  EU as well. ([#283], [#284])

### If you run your own

- **The D1 migration** adds the `workspace_location` table, which notes where each workspace's
  object is. `pnpm run deploy` applies it before the new code goes live.
- **Nothing else changes unless you set `DURABLE_OBJECT_JURISDICTION`.** "Keeping data in one
  jurisdiction" in `docs/self-hosting.md` covers it, with the database and the bucket of files.
  Unsetting it later moves nothing back.

## [0.34.1] - 2026-11-13

Gateweave Cloud's Track now keeps its database and attached files in the EU. Nothing changes for
a server you run yourself, and there is no migration in this release.

### Changed

- **Gateweave Cloud's database and files are in the EU.** track.gateweave.com's D1 database and
  its bucket of attached files moved to ones created with Cloudflare's `eu` jurisdiction, which
  guarantees where they run and store data. The old ones only had an Eastern Europe location hint,
  which does not. Everything was copied over, files with their type and uploader, including what
  was written while the release deployed. Workspaces live in Durable Objects, which move
  separately. Staging moved first. ([#280], [#281])

### Fixed

- `pnpm dev:seed` works again when local email is on. It used to stop at the first invitation,
  because the sample people have no mailbox to verify their address with. ([#279])

### If you run your own

- **Nothing to do.** The top level of `wrangler.jsonc`, which is what you deploy, is as it was;
  Gateweave Cloud's production now deploys its own `cloud` environment.
- If your `FILES` binding names a bucket in a jurisdiction, `pnpm run deploy` now creates a
  missing bucket in that jurisdiction too, instead of an empty one outside it. ([#281])

## [0.34.0] - 2026-11-13

Admins can now see who changed their workspace, and when. Each workspace adds the table for it
itself when it next wakes; there is no D1 migration in this release.

### New

- **Audit log.** Settings has a new Audit log page for admins. It lists who invited, removed or
  promoted whom, who joined or left, who added, renamed or deleted an agent or made or revoked its
  keys, who changed a team's name, key, cycles, automations, request form or intake email, who
  changed statuses, webhooks or GitHub connections, and who deleted labels, projects, issues or
  someone else's comment. The newest come first. The log keeps a deleted issue's key but not its
  title, and a webhook's host but not the rest of its address. It names people as the workspace
  knows them now, so someone who deleted their account appears as "Deleted member". Entries are
  kept for a year. Only admins can read it. ([#277])

### If you run your own

- The log holds the addresses invitations went to, for a year. If your privacy policy lists what
  Track keeps, add it; see Audit log in `docs/architecture.md`.
- Deploys can now check themselves. `pnpm test:smoke` with `TRACK_SMOKE_URL` set opens a
  deployment from outside and checks that sign-in, the service worker, sync and `/mcp` answer as
  they should. Gateweave Cloud's deploys run it after each environment goes live; see Checking a
  deployment in `docs/self-hosting.md`. ([#276])

## [0.33.0] - 2026-11-12

Track can now send notifications to people's phones and computers. This release has two
migrations, one in D1 and one in each workspace, and push stays off until the server has a key for
it.

### New

- **Push notifications.** Anyone can turn on push in Settings, Notifications, on each phone or
  computer they use Track on. News from their inbox that they get by email then also reaches those
  devices as it happens, one notification per issue, and a click opens the issue. News read in Track
  first is not pushed, and the email still follows ten minutes later if it stays unread. Each
  message is encrypted so that only that browser can read it, and passes through the browser's own
  push service: Google's for Chrome, Mozilla's for Firefox, Apple's for Safari, Microsoft's for Edge.
  Signing out on a device turns push off there. On iPhone and iPad, push works once Track is added
  to the Home Screen. ([#274])

### If you run your own

- **To turn push on,** make the key your server signs pushes with and set it in one go, so it is
  never shown: `node apps/web/scripts/push-key.mjs | pnpm wrangler secret put PUSH_VAPID_KEY`.
  Keep the key: a new one makes everyone turn push on again on each device. Name the browsers' push
  services in your privacy policy; see Push notifications in `docs/self-hosting.md`.
- `pnpm run deploy` applies the D1 migration (`0014_push_subscription`). Each workspace adds its
  own column when it next wakes.

## [0.32.0] - 2026-11-12

A backup Worker in the same Cloudflare account can now back up every workspace. There is no
migration in this release, and nothing changes until such a Worker binds to it.

### New

- **A way in for backups.** D1 can be backed up from outside the Worker, but a workspace's Durable
  Object can't: only Track's own code reads its SQLite. The Worker now exports a named entrypoint,
  `Backup`, for a backup Worker such as Gateweave Backup's. It lists the workspaces and runs a SQLite
  dump's reads in one, inside a transaction it always rolls back, so a backup sees one moment and
  can change nothing. It has no route: only a Worker in the same account with a service binding to
  it can call it. A name that isn't a workspace answers null, so a backup never makes an empty
  one. ([#272])

### If you run your own

- **To back up your workspaces,** bind a backup Worker to the entrypoint
  (`"services": [{ "binding": "TRACK", "service": "<your Worker>", "entrypoint": "Backup" }]`); see
  Backups in `docs/self-hosting.md`. The copies it makes hold your workspaces' issues and comments:
  keep them as you keep the database.

## [0.31.0] - 2026-11-11

The person who runs a server can now close sign-up and keep a list of who may make an account.
This release has four migrations, and nothing changes until the owner closes sign-up.

### New

- **Who runs this server.** Track now knows its server's owner: the oldest account that is a person,
  or on a new server the first account made. The owner gets a **This server** section on the account
  page. Changing anything there asks for a recent sign-in. If the owner deletes their account while
  sign-up is open, the next oldest person becomes the owner. ([#269])
- **Closed sign-up and the owner's list.** The owner can close sign-up. Then an account can be made
  only by:
  - an address on the owner's list, or at a domain on it (`@example.com` covers that domain, not its
    subdomains); the list has notes, a search and room for 5,000 entries, and shows whether each
    entry has an account yet;
  - an address with a pending invitation to a workspace, as before;
  - if the owner turns on **Trust** for it, the OpenID Connect provider Track is set up with, such as
    Gateweave ID, which keeps its own list. GitHub is never trusted this way.

  Every way of making an account (password, GitHub, OpenID Connect, invitations) gives the same
  refusal, and says nothing about which addresses have accounts. The database holds any other path
  to the same rule. ([#269])
- **Ask for access.** If `SIGN_UP_REQUEST_URL` is set to an https address, the sign-in page links to
  it while sign-up is closed. ([#269])

### If you run your own

- **Nothing changes unless you close sign-up.** Deploying applies migrations `0010` to `0013` and
  makes your oldest account the owner. Check that it's yours before you close sign-up. To hand the
  server to someone else, change `owner_id` in the `deployment` table.
- **The list holds addresses of people who may not have an account yet.** It is personal data in
  your D1 database (`sign_up_allow`). Mention it in your own privacy notice. ([#269])
- **`pnpm dev:seed` needs sign-up open**, since it signs its sample people up through the API.

## [0.30.7] - 2026-11-11

A changed webhook stops retrying what it no longer wants. There is no migration in this release.

### Fixed

- **Changing a webhook drops what it no longer wants.** Pausing a webhook already failed what it had yet to deliver,
  but changing its teams, events or agent dropped nothing: deliveries about a team taken off it, or of an event it
  stopped listening to, kept being retried to the receiver for up to about 17 hours. Each waiting delivery is now
  checked against the webhook as it is, and those it would no longer send fail with a reason its settings show. A
  delivery waiting its turn goes out with the webhook's URL and secret as they are when it is sent. ([#265])

### Changed

- **Dependencies are up to date**, among them Better Auth 1.7.18, Vite 8.3.6 and Wrangler 4.158. ([#266])

## [0.30.6] - 2026-11-09

Webhooks to a host on your own zone now come in through Cloudflare. There is no migration in this release.

### Security

- **Webhooks reach your own zone as anyone's requests do.** A request from the Worker to another host on its own zone
  went straight to that host's origin, past the security settings in front of it, such as Access or the WAF. A
  webhook's URL is the choice of whoever owns a workspace, so the Worker now runs with the `global_fetch_strictly_public`
  compatibility flag, and such a request comes in through Cloudflare like anyone's. A URL naming Track's own host with a
  trailing dot is refused, as the host itself is. ([#263])

### If you run your own

- **Deploy, and keep the flag.** It is in `wrangler.jsonc`. If you keep compatibility flags of your own elsewhere, add
  `global_fetch_strictly_public` to them. Requests to GitHub and to sign-in providers elsewhere are unaffected, and a
  provider on your own zone served by a Worker on a Custom Domain is reached as before. One on your own zone behind
  Access or a WAF rule now meets those rules, as a request from anywhere else would.
- **`pnpm install` no longer pulls in a flagged version of esbuild** through drizzle-kit, which only makes migrations.
  ([#258])

## [0.30.5] - 2026-11-07

Whoever runs a server with no email can now help someone back in. There is no migration in this release.

### Fixed

- **A way back in without email.** Without email nobody could reset a forgotten password, and `/forgot-password` told
  them to ask whoever runs the server, who had nothing to do about it. The self-hosting guide now says how: find the
  person's `id` in a list, run one statement, and pass on the link it prints. The link works once, for an hour. Using it
  signs the person out everywhere, as a reset does with email. ([#256])

### If you run your own

- **Nothing to do for this release.** Nothing changes on a server that sends email.
- **`CONTRIBUTING.md` now says where a newcomer can start.** ([#255])

## [0.30.4] - 2026-11-07

People now hear by email when the tries at their password run out. There is no migration in this release.

### Security

- **An email when the tries at a password run out.** Whoever holds a copy of a session can use up the person's
  allowance, which keeps them from changing their password in settings for a while. They now get an email at the first
  refusal, saying what happened and what to do, at most once a day and only at an address they have verified. The
  refusal doesn't wait for it, and it is the same as before. ([#250])

### If you run your own

- **Nothing to do for this release.** With no email set up, nothing changes.
- **The self-hosting guide now says where your database lives and how to choose.** A D1 database stays where it was
  made, so this is worth reading before your first deploy. ([#249])

## [0.30.3] - 2026-11-07

Reading a session takes one trip to the database instead of two. There is no migration in this release.

### Performance

- **One query fewer each time a session is read.** Better Auth read the session, then the person, as two queries, and
  each is a trip to D1's primary from wherever the Worker runs: measured at about 19 ms from Frankfurt, 109 from
  Virginia, 240 from Tokyo and 290 from Sydney with the primary in Eastern Europe. Opening a socket and fetching a
  snapshot now make two reads instead of three. ([#247])

### If you run your own

- **Where your database lives matters more than this does.** A D1 database stays where it was created, and every read
  and write of a session goes there. Nothing to do for this release, but if your people are far from it, that is where
  the time goes.

## [0.30.2] - 2026-11-07

Tries at a password are now held per person where a session asks for one, and the account settings can end every session
at once. There is no migration in this release.

### Security

- **A stolen cookie could guess at the password from as many addresses as it could be sent from.** Better Auth counts
  per client address, at five tries a minute. Changing a password and deleting an account now also share an allowance
  per person: 10 at once, refilling over an hour, within 30 that refill over a day. Over it, they answer 429 with the
  code `TOO_MANY_PASSWORD_TRIES`, and the page says so in words. It is spent before the password is checked, so the
  right password counts too and is refused once it has gone. ([#244])
- **"Sign out everywhere" in the account settings.** It asks for no password and ends every session of the account, this
  browser's too, because a stolen cookie may be a copy of this browser's and nobody can tell. This browser's copy of
  your workspaces is deleted with it, and open sockets close. The public demo hides it along with the other account
  forms. ([#245])

### If you run your own

- **Nobody can lock a person out with their address alone.** Only a request with a session for that account spends the
  allowance, and signing in is not part of it. Whoever holds the cookie can spend it, which keeps the person from
  changing their password in settings for a while. A password reset asks for no session, and signing out everywhere asks
  for no password.

## [0.30.1] - 2026-11-07

Twelve auth routes that no page uses are closed, and a test now notices when a Better Auth upgrade adds a route. There
is no migration in this release.

### Security

- **Twelve routes that no page uses now answer 404.** `/link-social` added another way into an account on a session
  alone. The other eleven manage OAuth clients and consents: `/oauth2/create-client`, `get-client`, `get-clients`,
  `update-client`, `delete-client`, `client/rotate-keys`, `client/rotate-secret`, `get-consent`, `get-consents`,
  `update-consent` and `delete-consent`. MCP clients go on registering themselves and signing in as before. ([#242])
- **An upgrade can no longer open a route unnoticed.** A test lists every route that answers, and a new one fails until
  someone decides whether it stays open. ([#242])

### If you run your own

- **If you call a closed route by hand, it stops working,** for example making an OAuth client with
  `/oauth2/create-client`. Nothing in the app uses them, and agents registering themselves don't.

## [0.30.0] - 2026-11-07

People can change their name and password on their account page. There is no migration in this release.

### Added

- **Your name and password on the account page.** A new name reaches everyone in your workspaces at once, in mentions
  already written too. Someone who signs in through GitHub or a sign-in provider has no password here, and the page says
  so. A name they change stays theirs: the provider's is read only when the account is made. ([#240])

### Security

- **A new password needs the current one, at five tries a minute.** The change emails the person and ends every other
  session, whatever the request asks, since whoever knew the old password may be the one asking. A tab left open in the
  browser that made the change carries on with the new session. ([#240])
- **A name is 1 to 100 characters, at sign-up too, and a rename changes nothing else.** Ten a minute. ([#240])

### If you run your own

- **Anyone holding a session can now rename that account,** within the rules above. There is no setting for it.
- **On a server without email, the password email is not sent.** Everything else about the change still happens.

## [0.29.5] - 2026-11-07

Track's pages now say what a browser may do with them. There is no migration in this release.

### Security

- **Pages sent no security headers,** so any site could put Track in a frame under its own buttons, and a script that
  got into a page could load and send anything. Every answer now gets `X-Content-Type-Options`, `Referrer-Policy` and,
  over HTTPS, `Strict-Transport-Security`. A page also gets `X-Frame-Options`, `Cache-Control: private, no-store` and a
  Content-Security-Policy with a nonce made for that response. The request form and attached files keep their stricter
  policies. ([#238])

### If you run your own

- **A member's picture shows only from GitHub or your sign-in provider's own host.** From anywhere else, their initials
  show instead.
- **Leave Web Analytics' automatic setup and Rocket Loader off for this hostname.** A zone setting that adds scripts to
  a page does nothing here or gets in the way. See "Your own domain" in `docs/self-hosting.md`.
- **A browser that has seen `Strict-Transport-Security` keeps to HTTPS on that host for a year,** which sign-in already
  needed.

## [0.29.4] - 2026-11-07

Someone signing up can no longer choose the address of their picture. There is no migration in this release.

### Security

- **An email sign-up could set any picture address,** and other members' browsers then fetched it, which told that
  server when they were looking and from where. The sign-up form sends no picture, so it is now dropped. GitHub's and a
  provider's stay. Pictures already stored are not changed. ([#236])

## [0.29.3] - 2026-11-07

Closes the account routes a stolen session cookie could use and the app does not. Self-hosted copies should update.
There is no migration in this release.

### Security

- **A stolen cookie could delete an account without its password.** Deleting an account asks for the password only where
  there is one, and Better Auth's `/unlink-account` removed a password on a recent session alone. On an account that
  also signs in with GitHub or a provider, a cookie under a day old could do both. The route is now closed. ([#234])
- **A stolen cookie could try passwords.** `/verify-password` and `/change-password` took one from any session. The app
  has no use for either, and both are closed. ([#234])
- **Other routes that any session could call and the app has no use for are closed:** `/update-user`, `/list-sessions`,
  `/list-accounts`, `/get-access-token`, `/refresh-token` and `/account-info`. An account keeps none of a provider's
  tokens, so the token routes had nothing to give. ([#234])

### Changed

- **These routes now answer 404,** for anyone who called them by hand. The app has no page for any of them, and changing
  a password still goes through a reset. ([#234])

## [0.29.2] - 2026-11-07

The members page no longer says an invitation was emailed before that is known. There is no migration in this release.

### Changed

- **A mail that fails to send now says why in Workers Logs,** with Cloudflare's error code and without the address. It
  used to log only a stack, with no reason. ([#229])

### Fixed

- **The members page said an invitation had been emailed, though it couldn't know.** The mail goes in the background, so
  an invitation to an address that had bounced before looked sent when it wasn't. The page now says the mail is on its
  way and offers the link in case it doesn't arrive. ([#229])

## [0.29.1] - 2026-11-07

This release fixes how account deletion counts owners and retries, and how an HTML email is read. It has two D1
migrations, which `pnpm run deploy` applies before the new code goes live. One adds a column and an index, and the other
replaces two triggers.

### Fixed

- **An owner who also had another role, such as `owner,admin`, was not counted as an owner when deleting an account.**
  Someone owning a workspace beside them was told they were its only owner, and such a co-owner could be missed as an
  owner to keep. ([#227])
- **Account erasures that keep failing no longer hold up the rest.** The daily cron asked for the 20 oldest, so twenty
  that kept failing left later people's names in their workspaces. It now asks those tried longest ago first. ([#227])
- **An HTML-only email to a team's intake address is now read in one pass.** Anyone who knows that address could send
  one that took quadratic time to turn into text. ([#226])

## [0.29.0] - 2026-11-07

People can delete their own account. This release has two D1 migrations, which `pnpm run deploy` applies before the new
code goes live; neither touches existing rows.

### Added

- **Delete your own account, on `/settings/account`.** Your name, address and picture go from every workspace you are in
  or left from this version on. That includes mentions, the history replicas catch up from, webhook deliveries and the
  search index. What you wrote stays with the team, under "Deleted member". The only owner of a workspace is told which
  one stands in the way. If you run Track yourself, [say what stays in your privacy
notice](docs/self-hosting.md#when-someone-deletes-their-account). ([#224])

### Changed

- **A workspace now keeps an owner in the database,** so two owners leaving at once can't leave it with none. ([#224])
- **New workspaces can't be called `mcp`, `oauth` or `request`,** because those addresses were already taken by the app.
  A workspace with one of those names keeps it, and the address stays as it was. ([#224])

### Fixed

- **A comment or description made of many brackets or backticks could stall a workspace for over ten seconds,** measured
  in Node at the 100,000-character limit, because of how mentions were found. They are now found in one pass over the
  text. ([#224])
- **Webhook deliveries waiting for their turn still went out after their webhook was paused or deleted.** ([#224])

## [0.28.3] - 2026-11-07

A deployment with no `BETTER_AUTH_URL` now marks its cookies `Secure`. No migration.

### Fixed

- **Session cookies had no `Secure` on a deployment without `BETTER_AUTH_URL`.** The setting is optional, and without it
  a browser could send the cookie over plain HTTP, such as on the first request to a custom domain. Now it can't, unless
  this is local dev. Cookies keep their names, so nobody is signed out. Sign-in needs HTTPS on your own domain, as it
  already did with the setting, and the guide now says so. ([#222])

### Changed

- **The README shows the product on its first screen,** with a recording, the demo and the Deploy button. ([#221])

## [0.28.2] - 2026-11-06

Branches now build on a copy made with the Deploy button, and a deployment without its secret no longer runs. No
migration.

### Fixed

- **Every push to a branch of a button's copy failed its build.** The button turns Preview builds on, and Wrangler will
  not build a Preview without a `previews` block in `wrangler.jsonc`. So each branch showed a failed build, Dependabot's
  included. Those builds now pass. ([#219])
- **A deployment missing the database or `BETTER_AUTH_SECRET` now answers 503,** says why, serves nothing else, and
  refuses mail for intake addresses, dropping what a machine sent. A deployed Worker needs the secret to deploy, so this
  reaches a Preview given a database and no secret of its own. ([#219])
- **`update-copy` no longer guesses or leaves anything behind.** A line a copy rewrote that stands twice in
  `wrangler.jsonc` could land on the wrong one, so it is now left to a person. A run stopped halfway left a replacement
  that falsified the copy's history and stopped the next run. ([#218])

### Changed

- **The self-hosting guide says what a Preview gets:** none of the Worker's bindings or secrets, where it used to say
  Previews share the database. It says how to give them what they need, and that Dependabot's pull requests on a copy
  are not needed. `update-copy` keeps Dependabot's file out once a copy has deleted it. ([#219])

### Upgrading

No migration. If you gave a Preview a database, give Previews a secret of their own, or they now answer 503: `pnpm
wrangler preview base-config secret put BETTER_AUTH_SECRET`. Anyone with an account on such a Preview should treat its
sessions as forgeable until then.

## [0.28.1] - 2026-11-06

A copy's settings now stay through a deploy. If you set anything on a self-hosted copy as a Text variable in the
dashboard, read this one: it may have been gone since your last deploy. No migration, and the protocol stays at version
26.

### Fixed

- **Settings made in the dashboard stay through a deploy.** Wrangler removes a plain-text variable it does not find in
  `wrangler.jsonc` unless `keep_vars` says otherwise, and ours did not. So every push and every `update-copy` took away
  what had been set as a Text variable, without a word. `TURNSTILE_SITE_KEY` going stops the request forms, and email
  and the legal pages could go the same way. Secrets were not affected, and neither was Gateweave Cloud. ([#215])
- **`update-copy` reads `wrangler.jsonc` as data.** It searched the file's text for a Worker's name and database, so a
  release that renamed `database_name` could get through on a copy with default names, and one that changed its own
  staging database could stop an update for no reason. ([#213])

### Changed

- **The self-hosting guide says to use the Workers Paid plan.** It used to say a free account is enough. It also says
  where the Git account is on the Deploy form, and what to do when GitHub refuses an update's push because a commit
  carries a private address. ([#214], [#215])

### Upgrading

No migration. After updating, look through the Worker's variables in the dashboard and set again what has gone. A site
key missing there means the request forms were not open. A variable taken out of `vars` in `wrangler.jsonc` now stays on
the Worker until someone removes it in the dashboard.

## [0.28.0] - 2026-11-05

A deployment can now link its legal notice, privacy policy and terms. Updating a self-hosted copy needs no migration,
and nothing changes until you set them. The protocol stays at version 26. ([#209])

### Added

- **Links to your legal pages.** Three optional settings, `LEGAL_NOTICE_URL`, `PRIVACY_POLICY_URL` and `TERMS_URL`, are
  linked from the pages around signing in, the workspace list, the workspace menu, where they also work offline, and a
  team's public request form. With `TERMS_URL` set, the sign-in page also says that continuing means agreeing to them.
  Track comes with no legal pages of its own and never links to Gateweave's. ([#209])

### Upgrading

No migration. To show links, set any of the three addresses; see `docs/self-hosting.md`.

## [0.27.0] - 2026-11-05

People can now follow a team's intake, and hear of each request that comes through its form or email address. Updating a
self-hosted copy needs no new setting. The protocol moves to version 26, so clients reload and re-sync. ([#207])

### Added

- **Following a team's intake.** A request filed through a public form or an intake email told nobody, so someone had to
  open the intake page to find it. Anyone can now follow a team's intake from that page. Each new request reaches them
  as a new kind of notification, "New requests", in the inbox and by email unless they change it, and subscribes them to
  the request, so they hear of comments, replies and the decision. Whoever turns on a form or address starts out
  following, and leaving the workspace ends it. A stranger's text still mentions nobody. ([#207])

### Upgrading

Durable Object migration `0030_intake_followers` adds one column with an empty default, and runs by itself when each
workspace wakes. A form or address that is already on stays silent until someone follows its team's intake: open the
intake page and press Follow.

## [0.26.6] - 2026-11-05

Sessions and invitations past their time now go by themselves. Updating a self-hosted copy needs no migration and no
new setting, and the protocol stays at version 25. ([#205])

### Fixed

- **What was past its time stayed.** Better Auth removes a session or a verification only when something looks it up, so
  one nobody came back for stayed for good, with the address and browser it came from, and an invitation kept the address
  it was sent to. A daily Cron Trigger now deletes sessions, verifications, OAuth tokens, client assertions and
  invitations past their time, in batches. Nothing anyone can see changes. ([#205])

### Upgrading

Deploying creates the Cron Trigger, at 03:23 UTC, from `wrangler.jsonc`. If you keep your own copy of that file, add
`"triggers": { "crons": ["23 3 * * *"] }`, or the rows stay. It counts toward your account's limit of Cron Triggers. The
first run deletes everything already past its time.

## [0.26.5] - 2026-11-05

Opening a workspace wrote the member's name and email address into Workers Logs. Updating a self-hosted copy needs no
migration and no new setting, and the protocol stays at version 25. ([#203])

### Fixed

- **People's names and addresses reached the logs.** The request that opens a workspace's socket carried the member's
  whole profile in a header, and Workers Logs records that request's headers for seven days, so anyone who can read a
  deployment's logs could read them. It now carries only the person's id, and the gateway hands over the profile first
  by RPC, whose arguments are not logged. What is already in the logs ages out by itself. ([#203])

### Upgrading

During the deploy, a tab can reach an old gateway with a new object or the other way round. Its socket is refused and it
reconnects, as with any deploy. A gateway you changed yourself must call `syncMember` before opening a socket, and send
the member's id rather than their profile.

## [0.26.4] - 2026-11-05

A Worker with nothing to do with Track could use up the sign-in limits of every other Worker. Updating a self-hosted
copy needs no migration and no new setting, and the protocol stays at version 25. ([#201])

### Fixed

- **One Worker could use up what another needs.** Every Worker on Cloudflare reaches Track from one address, so
  Track's sign-in limits counted them all as one caller, and enough junk from any of them could stop a provider's
  logout reaching Track. A Worker is now counted by its zone, which Cloudflare sets and a sender cannot change. Anyone
  else is counted by their address as before, whatever they claim. ([#201])

## [0.26.3] - 2026-11-05

A tab left open could keep someone out of their workspace after signing in again. Updating a self-hosted copy needs no
migration and no new setting, and the protocol stays at version 25. ([#198])

### Fixed

- **A tab left open could stand in the way of the next sign-in.** A new tab said "Your session has ended" though the
  person had just signed in, or stayed on "Loading…", until the old tab was reloaded or closed. A tab told that its session had ended now connects again when a new tab asks, and
  tells every tab what it finds. A tab whose local copy is deleted by signing out in another tab now reloads, unless
  the person is still signed in and has only left the workspace. ([#198])

## [0.26.2] - 2026-11-04

Signing out at a provider could leave someone signed in to Track. Updating a self-hosted copy needs no migration and
no new setting, and the protocol stays at version 25. ([#196])

### Fixed

- **A provider's logout could be lost.** If the provider stopped waiting for the answer, Workers cancelled the
  request and the session stayed, which happened on Gateweave Cloud. A logout that has arrived is now seen through.
  When Track cannot fetch the provider's keys at that moment it answers 503 rather than 400, so that a provider can
  try again, and nothing ends until the token has been checked. ([#196])

## [0.26.1] - 2026-11-04

Better Auth 1.7.16, a security release, so anyone running a copy should update. Updating a self-hosted
copy needs no migration and no new setting, and the protocol stays at version 25. ([#194])

### Security

- **Better Auth 1.7.16.** Email verification and email-change links worked for an account other than the
  one they were issued to. Generic OAuth profiles are now bound to the ID token's subject, which signing
  in through an OpenID Connect provider rests on. ([#194])

## [0.26.0] - 2026-11-04

Every signed-in page carried the session's token in its HTML, and signing in with GitHub stored
GitHub's token where nothing used it, so anyone running a copy should update. GitHub's automation
also now moves an issue only when a pull request is about it. Updating a self-hosted copy applies one
D1 migration, which deletes those stored GitHub tokens, and needs no new setting; the protocol stays
at version 25. ([#190], [#191], [#192])

### Security

- Every signed-in page carried the session's token in its HTML, where a saved page or anything that
  keeps a copy of the document would have it too. The cookie is `HttpOnly` to keep it from there, and
  no page reads it, so pages no longer get it. Better Auth's `/get-session` still answers a script
  with it, so this keeps the token out of documents, not out of reach of a script already running in
  the page. ([#190])
- Signing in with GitHub stored GitHub's access token, unencrypted, in `account`. Nothing read it:
  Track never acts for someone there, and its GitHub integration makes an exchange of its own. Track
  now keeps none of them, and a migration deletes the ones already stored. ([#192])

### Changed

- **A pull request that only mentions an issue in its description links it and no longer moves it.**
  An issue named to say it was out of scope used to go to In Review with no work done on it. The
  branch name, the title and a closing word such as "Fixes ENG-12" still move an issue, and a closing
  word added by a later edit moves it when the edit arrives. ([#191])

## [0.25.0] - 2026-11-04

Track can sign people in through an OpenID Connect provider, and a password can no longer reach a
page's URL, so anyone running a copy should update. Updating a self-hosted copy applies one D1
migration, which only adds a column, and needs no new setting; the protocol stays at version 25.
([#183], [#184], [#187], [#188])

### Security

- Pressed before the page's script had run, on a slow connection for example, the submit button on
  the sign-in and password reset pages made the browser send the form itself, with the password in
  the URL: in the address bar, the history and any log of requests. These buttons now stay disabled
  until there is a script. ([#188])

### Added

- Sign in through any OpenID Connect provider, such as Gateweave ID, Pocket ID or Keycloak, with
  `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, and `OIDC_PROVIDER_NAME` for the button.
  Signing out at the provider ends the sessions it started. Without them nothing changes. See
  docs/self-hosting.md. ([#187])
- `scripts/update-copy.mjs` updates a copy made with the Deploy button, which `git pull` cannot:
  that copy shares no history with this repository. See docs/self-hosting.md. ([#183], [#184])

### Changed

- A refused sign-in through GitHub comes back to the sign-in page with an explanation, not to
  Better Auth's error page. ([#187])

## [0.24.0] - 2026-11-04

A new workspace now learns how to move in from another tracker, and dependencies are up to date.
Updating a self-hosted copy needs no migration and no new setting; the protocol stays at version
25. ([#179], [#180])

### Added

- The guided start has two more issues: bringing issues from another tracker (Settings, Import,
  from Jira's CSV export, a Linear team, a GitHub repository, CSV or another workspace's JSON
  export), and linking pull requests from GitHub (Settings, GitHub). ([#179])

### Changed

- Dependencies are updated. postal-mime, which reads intake email, goes to 4.2.0, with fixes for
  how it reads malformed messages, and wrangler to 4.156.0. ([#180])

## [0.23.0] - 2026-11-02

Teams can move from Jira, and moving from Linear keeps more. Updating a self-hosted copy needs no
migration and no new setting; the protocol stays at version 25. ([#174], [#175], [#176], [#177])

### Added

- Settings, Import reads Jira's CSV export (Filters, Export, Export Excel CSV (all fields)):
  every label, comments with who wrote them, Jira's dates, parents named by issue id, story
  points, issue types other than Task as labels, and the status category of a team's own status
  names. Descriptions and comments in Jira's wiki markup become Markdown: headings, lists, code
  with its language, tables, links, quotes and inline styles. Attachments stay in Jira, and each
  one shown in the text becomes a note naming its file. ([#176], [#177])
- A Linear import brings the relations between the team's issues (blocks, duplicate, related)
  and the team's projects with their description and document, status, lead, target date and
  updates. ([#177])

### Fixed

- In local development (`pnpm dev`), the optional settings that `.dev.vars.example` says to
  uncomment, such as the Turnstile keys, `INTAKE_EMAIL_DOMAIN` and the GitHub App's, now take
  effect. Before, the list of settings it loaded stopped at `EMAIL_FROM`. ([#174])

## [0.22.0] - 2026-11-02

Long lists and tables are much faster, issues with very long comment threads keep working, text
with invisible broken characters is cleaned or refused, and intake email is safe from a slow
header. Updating a self-hosted copy applies a migration in each workspace's database, which runs
on its own; there is no D1 migration and no new setting. The protocol stays at version 25.
([#168], [#169], [#171], [#172], [#173])

### Security

- A crafted header in a message to a team's intake email address could make the Worker spend
  CPU time that grew with the square of its length. postal-mime, which reads those messages, is
  updated to 4.0.8 (GHSA-f2hq-32vh-53cc). ([#173])

### Fixed

- An issue whose comments added up past about 10 MB could take no more comments, and its newest
  ones were not found by search. Such an issue's comments are now indexed apart, so it takes new
  comments and all of them stay searchable. The migration moves only issues past 1 MiB of
  comments. ([#169])
- A picker that had just closed could take the next click or Escape meant for what lay under it,
  such as the next row's priority picker in a table. Menus and pickers now leave the page as soon
  as they close. ([#172])

### Changed

- Issue lists draw only the rows near the screen. Changing 2,000 issues at once now shows in about
  135 ms instead of 1,160, and opening a workspace from the device's copy in about 340 ms instead
  of 1,100. Rows are measured, so the list holds at any font size, and screen readers hear each
  row's place in the list. When a change is refused because its issue is gone, the message says
  so apart from other refusals. ([#171])
- The issue table also draws only the rows near the screen, measured so they hold at any font
  size. J/K and the arrow keys move between its rows as in a list, and its header row stays at the
  top as it scrolls. ([#172])
- Text with NUL characters or lone halves of an emoji's character pair is refused by the server,
  since it confused search or came back silently changed. The app, request forms, intake email,
  the guided start, the importer and GitHub titles clean such text instead, so people do not run
  into errors. Text already stored stays as it is. ([#168])

## [0.21.1] - 2026-11-02

Open tabs lose their connection when their session ends, exports handle large archives, and bulk
edit follow-ups. Updating a self-hosted copy needs no migration and no new setting; the protocol
stays at version 25. ([#161], [#163], [#164], [#166])

### Security

- A tab's live connection now closes when its session ends: signing out, revoking sessions,
  resetting the password or deleting the account. A connection whose session has expired closes
  too. Before, an open tab kept syncing until the workspace restarted. The tab then reconnects
  if the person is still signed in, or asks them to sign in again. ([#164])

### Fixed

- Exports page through large archives instead of fetching them in one answer, and when an export
  fails it says why: offline, signed out, no access, or a server error. Issues restored while an
  export runs are no longer left out. Tabs still on v0.21.0 keep getting the answer they expect,
  or an error rather than a short file; that answer is sized by its bytes, so archives of many
  small rows still fit and only ones that are really too big are refused. ([#163], [#166])
- Bulk edit: changes made offline and refused after a reload are summed up in one message instead
  of one per issue, collapsing a group no longer unpicks its issues, refusals are grouped by
  reason, and a tab that has stopped syncing says so instead of calling the change not valid.
  ([#161])

## [0.21.0] - 2026-11-02

Archived issues are whole again whenever there is a connection: their page, exports and imports.
Updating a self-hosted copy needs no migration and no new setting; the protocol stays at version
25. ([#159])

### Added

- An archived issue's page loads the whole issue from the server while online: its description,
  labels, people, dates, comments, history, proposals and pull requests, read-only, with Restore
  as before. Offline it keeps the short view and says the rest needs a connection. ([#159])
- Two read-only routes beside the sync snapshot, behind the same membership checks: one issue
  with everything that belongs to it, and a workspace's or a team's archived issues. ([#159])

### Changed

- Exports fetch archived issues from the server, so the CSV fills in their cells and the JSON
  lists them whole, with their comments and history. Offline, an export that includes archived
  issues stops and offers to leave them out, and a JSON made that way says how many it left out.
  ([#159])
- The JSON import brings archived issues along, with their comments and relations, and archives
  each one once it is in. Slim rows from v0.20 exports still stay behind, with a note. ([#159])

## [0.20.1] - 2026-11-02

Bulk edit stays quick on large selections, and two follow-ups to v0.20.0's security fixes.
Updating a self-hosted copy needs no migration and no new setting; the protocol stays at
version 25. ([#156], [#157])

### Fixed

- Changing several hundred issues at once froze the tab for many seconds. The changes now go out
  as one batch and the page redraws once per frame: about 680 issues show their change in under
  half a second. A failed batch says in one message how many issues were left as they were,
  instead of one message per issue. The bar's menus and Ctrl/Cmd+A no longer open where they do
  not apply, and issues hidden by a filter leave the selection. ([#157])
- Mail to a request's reply address is now parsed only after its address is found, so mail to
  made-up reply addresses costs nothing. When attaching files, every refused file is reported,
  including first tries made offline, and each one can be saved again from the device's copy.
  ([#156])

## [0.20.0] - 2026-11-02

Pick several issues and change them at once, in lists, tables and on the board; archived issues
weigh much less on each device; and two security fixes. Updating a self-hosted copy needs no
migration and no new setting. The protocol goes to version 25, so open tabs reload and every
browser starts again from a fresh copy of its workspaces. ([#148], [#149], [#150], [#151],
[#153], [#154])

### Security

- An attached file's upload belongs to whoever attached it. The browser links a file before its
  upload finishes, so another member could see its id; the first upload to an id now wins
  atomically, and anyone else's upload to it is refused instead of being taken as done. ([#150])
- Leaving a workspace, and deleting a user, now tell the workspace at once, so the person's open
  tabs lose access as they do when an admin removes them. Mail to a request's reply address is
  checked against the request and its sender before it counts against any limit or stores any
  attachment. ([#153])

### Added

- Bulk edit: pick issues by a checkbox, X, Shift or Ctrl/Cmd+A in lists, tables and on the board,
  then set their status, priority, assignee, labels, project or cycle, archive the closed ones,
  or delete them, from a bar at the bottom. Each change is the same one a single issue's menu
  makes, so history, the inbox and webhooks see it as usual. ([#148], [#151], [#154])
- Track has its own icon: an issue in progress, on the dark tile of the new Gateweave mark.
  ([#152])

### Changed

- Archived issues stay in each browser's copy only as a slim row: key, title, status, team,
  project, cycle, parent and estimate. Lists, boards, the archive page, links, progress and search
  by key or title work from it, offline too; an archived issue's description, comments and
  history need a connection. JSON exports list archived issues apart, with what is known of them.
  ([#149])

## [0.19.0] - 2026-11-01

Admins can connect GitHub by installing a GitHub App, files can be attached while offline, and a
deployment can cap each workspace's attached files. Updating a self-hosted copy applies a D1
migration (`pnpm run deploy` applies it before the new code goes live) and a migration in each
workspace's database, which runs on its own. The protocol stays at version 24. The new settings
are optional: `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and
`GITHUB_APP_WEBHOOK_SECRET` turn on the GitHub App, and `ATTACHMENT_QUOTA_MB` caps attached
files per workspace (see `docs/self-hosting.md`). ([#131], [#138], [#141])

### Added

- A GitHub App that admins install from Settings, GitHub, on the repositories they choose, next
  to adding a webhook by hand. An installation connects to a workspace only once GitHub vouches
  for it and the person controls the account it is on: an active admin of the organization, or
  the owner of the personal account. The app needs the Organization › Members: Read permission
  for that check. Webhooks keep working, for self-hosters without an app. ([#141])
- Files attached while offline, or whose upload fails on the network, wait in the browser and
  upload when the connection returns. Until then the text marks them as waiting, and images show
  from the device's copy. A file waits for the person who attached it, even across an expired
  session. ([#131])
- `ATTACHMENT_QUOTA_MB` caps what each workspace keeps in attached files. Uploads past it get a
  clear refusal, and emailed requests still come in, without the attachments that do not fit.
  Unset, storage is unlimited, as before. ([#138], [#145])

## [0.18.0] - 2026-11-01

Teams can take requests into an intake, from a public form and by email; projects have updates,
a health and insights; templates can make issues on a schedule. Updating a self-hosted copy
applies five migrations in each workspace's database, which run on their own; there is no D1
migration. The new settings are optional: `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` open
teams' request forms, and `INTAKE_EMAIL_DOMAIN`, with Email Routing, turns on their intake email
addresses (see `docs/self-hosting.md`). The protocol goes to version 24, so open tabs reload and
sync again. ([#109], [#114], [#118], [#125], [#128], [#133])

### Added

- Team intake: requests wait on a team's intake page until a person accepts them into the
  workflow or declines them with a reply. Members file them in the app and agents over MCP
  (`triage_request`). ([#109])
- A public request form per team, behind Turnstile, that admins turn on and share, and an intake
  email address per team, through Email Routing. Attachments of emailed requests are kept with
  the request. Both are rate limited. ([#109], [#126])
- Whoever filed a request through the form or by email is emailed the decision, and members who
  follow it hear of it in their inbox. A reply to the decision email becomes a comment on the
  request, without the text it quotes. ([#118], [#133])
- An agent's decision on a request becomes a proposal, whatever it is set to propose: only
  people decide on requests. Accepting it makes the decision as the person, with the agent's
  drafted reply. ([#125])
- Project updates: a health (on track, at risk, off track) and a note, kept as the project's
  history, shown on the projects page, sent to webhooks and available over MCP
  (`post_project_update`, `list_project_updates`). ([#114])
- Insights per project, across its teams, and filters by label and assignee on team and project
  insights. Over MCP, `get_insights` gives an agent a team's or a project's numbers. ([#116],
  [#117], [#119])
- Recurring issues: a template can make its issue every 1 to 99 days, weeks or months, at
  midnight in the time zone its schedule names. ([#128])
- Over MCP, `get_issue` names what filed a request or wrote a reply on its own: Request form,
  Email, GitHub or Track. ([#134])

### Changed

- Lists, boards and views no longer go through archived issues on every change, so a workspace
  with many of them stays as quick to edit. ([#124])
- Settings tabs fit in one row on a desktop, and menus keep clear of the window's edges and are
  at least as wide as what opened them. ([#129], [#130])

### Fixed

- In Node 22, a client whose reconnect was refused stayed "connecting" instead of finding out
  why. ([#123])

## [0.17.0] - 2026-11-01

Teams can keep issue templates, and each team has an insights page. Updating a self-hosted copy
applies a migration in each workspace's database, which runs on its own; there is no D1
migration and no new setting. The protocol goes to version 19, so open tabs reload and sync
again. ([#112])

### Added

- Issue templates per team, kept by any member under Settings, Templates: a name and the title,
  description, priority, assignee and labels a new issue starts with, up to 50 per team. Start
  an issue from one in the create dialog's Template menu or with "Create issue from …" in the
  command palette. ([#112])
- Over MCP, `get_workspace` lists each team's templates, and `create_issue` takes one by name.
  Fields given in the call win over the template's. ([#112])
- Team insights, from a button in the team header: open, created and closed counts and the
  median cycle time over the last 4, 12 or 26 weeks, issues created and closed by week in the
  team's time zone, and open issues by status, assignee and label. ([#111])
- A JSON import that keeps the file's teams brings along their own statuses, such as
  "Ready for QA", instead of moving those issues to the first status of the same category.
  ([#110])

### Fixed

- An issue's Labels menu offers "Create label" when no label matches what was typed, including
  in a workspace with no labels yet. ([#112])

## [0.16.0] - 2026-11-01

Teams can have Track archive closed issues and close stale ones on its own. Updating a self-hosted
copy applies a migration in each workspace's database, which runs on its own; there is no D1
migration and no new setting. The protocol goes to version 18, so open tabs reload and sync
again. ([#107])

### Added

- Team automations, set by admins in the team settings: archive completed and canceled issues,
  and cancel backlog and unstarted ones, once no one has touched them for 1 to 24 months. Each is
  off until turned on, and the settings say how many issues the first run would change. ([#107])
- Track applies them about once a day, with an entry in each issue's history and an
  `issue.updated` webhook, but nothing in anyone's inbox. A team's archive page says when issues
  arrive on their own. ([#107])
- Over MCP, `get_workspace` gives each team's `archiveAfterMonths` and `closeAfterMonths`. ([#107])

### Changed

- The teams settings wrap a team's actions below its name on narrow screens. ([#107])

## [0.15.0] - 2026-11-01

Closed issues can be archived out of lists and boards. Updating a self-hosted copy applies a
migration in each workspace's database, which runs on its own; there is no D1 migration and no
new setting. The protocol goes to version 17, so open tabs reload and sync again. ([#105])

### Added

- Archive a completed or canceled issue from its page, and it leaves the lists and boards of its
  team, project, cycle and saved views, and My issues. Search, its page, its history and the
  progress of its project, cycle and parent keep it. ([#105])
- Each team has an archive page, linked from the team page once something is in it and from the
  command palette, where archived issues can be restored. Reopening an archived issue restores
  it too. ([#105])
- Over MCP, `search_issues` takes `archived`, every issue says whether it is archived, and
  `update_issue` archives or restores an issue. Webhooks send it as `issue.updated`, with
  `archivedAt`. ([#105])

## [0.14.1] - 2026-11-01

Webhook payloads name the issue's assignee. Updating a self-hosted copy needs no migration and no
new setting. ([#103])

### Added

- Issues in webhook payloads carry `assignee`: the member's id and their name as of the event, or
  null when no one is assigned, so a receiver can show who `assigneeId` is. ([#103])

## [0.14.0] - 2026-11-01

Each team has its own workflow statuses. Updating a self-hosted copy applies two migrations in
each workspace's database, which run on their own and give every existing team the six statuses
it had; there is no D1 migration and no new setting. The protocol goes to version 16, so open tabs
reload and sync again. ([#100])

### Added

- Workflow statuses per team. Under Settings, Teams, Statuses, an admin adds statuses, renames,
  recolors and reorders them, and removes one by moving its issues to another. Every status is
  in one of five categories (backlog, unstarted, started, completed and canceled), and the
  category decides what it means: completed and canceled statuses close an issue, and completed
  ones count as done in cycles, projects and sub-issues. A team keeps at least one completed
  status. ([#100])
- Pages that show several teams' issues, such as My issues, give statuses that share a key one
  column or group, so every team's built-in statuses line up. ([#100])
- Webhook payloads name the issue's status as its team does (`statusName`) and say its category
  (`statusCategory`). ([#100])
- Over MCP, a status is named by its key or its name. `get_workspace` lists each team's
  statuses in order, and issues come back with `statusName`. ([#100])

### Changed

- GitHub moves an issue to the status of the old key while the team has it in the same
  category, and otherwise to the team's first status of that category. ([#100])
- Imports match a status by name in the team, then take the team's first status of the same
  category. JSON exports carry the teams' statuses. ([#100])
- A new issue without a status gets its team's first status, Backlog unless the team changed it.
  ([#100])

### Fixed

- A picker opened just as another one closes, such as a row's priority right after its status,
  stays open instead of closing again. ([#102])

## [0.13.1] - 2026-10-31

Dialogs stay within a short window. Updating a self-hosted copy needs nothing: no migration, no
new setting and no protocol change.

### Fixed

- A dialog taller than the window, such as a new issue with a long description or a webhook with
  many events, scrolls inside itself, so its title and its buttons stay in reach. ([#97], [#98])

## [0.13.0] - 2026-10-31

The MCP server's `get_workspace` says who is calling, so an agent can find the issues assigned to
it. Updating a self-hosted copy needs nothing: no migration, no new setting and no protocol
change. ([#95])

### Added

- `get_workspace` names the caller as `you`: their member id, name and role in the workspace.
  Issues assigned to them carry that id as their assignee. Gateweave Agents' ready-made "Work on
  Track issues" reads it with an agent member's key, to start a run for each issue assigned to
  that agent. ([#95])

## [0.12.0] - 2026-10-31

Mention people in descriptions and comments, and hear when an issue you are assigned is due.
Updating a self-hosted copy applies a migration in each workspace's database, which runs on its
own; there is no D1 migration and no new setting. The protocol goes to version 15, so open tabs
reload and sync again. ([#93])

### Added

- @-mentions. Typing `@` in a description, a comment or the new-issue dialog offers the
  workspace's members, people first, and picking one mentions them. Someone mentioned is
  subscribed to the issue, unless they unsubscribed before, and hears of it in their inbox, once
  per comment; editing a text tells only the people it adds. Mentions of agents and of oneself
  tell nobody, and a mention inside code is text. Agents over MCP mention people with the same
  Markdown, `[@Name](mention:<member id>)`, which the app shows with the member's current
  name. ([#93])
- Due-date reminders. On the day an open issue is due, from 09:00 in its team's time zone (the
  one its cycles follow, or UTC), Track tells its assignee in their inbox, once per due date.
  ([#93])
- Mentions and due dates in Settings, Notifications. Both are emailed until you choose
  otherwise, and someone who turns mentions off is neither subscribed nor told by one. ([#93])

## [0.11.0] - 2026-10-31

Inbox news you leave unread can follow you by email, and you choose what reaches your inbox and
your email. Updating a self-hosted copy applies a migration in each workspace's database, which
runs on its own; there is no D1 migration, no new setting and no protocol change. Email follows
`EMAIL_FROM` as before. ([#91])

### Added

- Notification settings. Settings, Notifications lets each person choose, per workspace, where
  each kind of news goes: being assigned or unassigned, comments, status changes and agents'
  proposals reach the inbox and email, the inbox alone, or nowhere. Being assigned and comments
  are emailed until you choose otherwise. News turned off stays out of the inbox, and you stay
  subscribed to the issue. ([#91])
- Inbox email. News you want by email that stays unread for ten minutes is emailed, with that
  of other issues, at most once an hour per workspace. Reading, archiving or snoozing it in Track
  first keeps it out of your email. Email goes only to verified addresses, and each one has a
  link that turns it off without signing in, which mail clients offer as one-click unsubscribe
  when Track is served over HTTPS. ([#91])

## [0.10.0] - 2026-10-31

GitHub: pull requests and commits that name an issue link to it and move it along. Also display
options in saved views. Updating a self-hosted copy applies two migrations in each workspace's
database, which run on their own; there is no D1 migration and no new setting. The protocol goes
to version 14, so open tabs reload and sync again. ([#88], [#89])

### Added

- GitHub connections. An admin adds one in Settings, GitHub, and sets it as a webhook on a
  repository or an organization. Pull requests link the issues their branch, title or
  description names, and the issue page lists them with their state. A draft moves its issues to
  In Progress and an open pull request to In Review. A merge moves the issues it fixes, named by
  its branch or after "Fixes", "Closes" or "Resolves", to Done, as does a commit to the default
  branch that says so. Track never moves an issue back, nor out of Done or Canceled, and each
  move's activity links the pull request or commit. The issue page copies a branch name for the
  issue, the inbox and webhooks name GitHub as the actor, and MCP's `get_issue` lists an issue's
  pull requests. The public demo takes no deliveries. ([#89])
- Display options. A Display menu groups the list and the board by status, priority, assignee,
  project or nothing, orders them by hand, priority, due date, last update or creation, and
  picks the properties rows and cards show. The options live in the page's URL and in saved
  views, so everyone opening a view sees the same page. Dragging an issue into another group
  sets that field. ([#88])

### Changed

- The table's columns and sort follow the page's URL and saved views instead of one browser's
  storage, so columns hidden before this version show again. ([#88])

## [0.9.0] - 2026-10-31

An inbox of your own: people hear of assignments, comments, status changes and agents' proposals
on the issues they follow. Updating a self-hosted copy applies two migrations in each workspace's
database, which run on their own; there is no D1 migration. The protocol goes to version 12, so
open tabs reload and sync again. ([#86])

### Added

- Subscriptions and an inbox. Filing, commenting on or being assigned an issue subscribes a
  person, and anyone can subscribe or unsubscribe from the issue page; existing workspaces
  subscribe the creators, assignees and commenters of their issues when they update. Subscribers
  hear of comments, status changes and agents' proposals, and the assignee hears of being
  assigned. The Inbox page keeps one row per issue with its latest news and unread count, to read,
  snooze or archive, and news brings a snoozed or archived item back. Opening an issue reads it.
  The sidebar and the installed app's icon show the unread count. Nobody hears of their own
  changes, imports tell no one, and agents have no inbox: webhooks tell them. Each person's
  subscriptions and inbox reach only their own browsers. ([#86])

### Changed

- The public demo and `pnpm dev:seed` plan a few Engineering issues into its current cycle. ([#85])

## [0.8.0] - 2026-10-31

Cycles: a team can work in fixed runs of one to four weeks, and Track moves them on by itself.
Also webhook events for relations, and importing Track's own JSON export. Updating a self-hosted
copy applies a migration in each workspace's database, which runs on its own; there is no D1
migration. The protocol goes to version 11, so open tabs reload and sync again. ([#82])

### Added

- Cycles. An admin turns them on for a team, with a length of one to four weeks, the day the next
  one starts and the time zone its days follow. The workspace keeps two cycles ahead, completes
  each at midnight after its last day and moves its unfinished issues to the next one, as Track.
  Issues are planned into a cycle from their page, the new-issue dialog or the table. A team's
  cycles page lists the current, upcoming and completed ones with their progress, and each cycle
  has a page with its dates, progress in issues and points, a burn-up and its issues. Filters and
  saved views can follow the current or next cycle. MCP's `get_workspace` lists open cycles, and
  `search_issues`, `create_issue` and `update_issue` take `cycle` as `"current"`, `"next"` or a
  number. Webhook events for the moves Track makes carry an actor of type `system`. ([#82])
- Webhook events for relations: `relation.created` and `relation.deleted`, with both issues and
  the relation. New webhooks leave them off until chosen. ([#78])
- Settings, Import reads Track's own JSON export as well as CSV, so a workspace or a team can move
  to another workspace, such as from a self-hosted copy to Gateweave Cloud. Issues keep their
  comments, parents, labels, projects and relations, and the file's teams can be kept. Repeating
  an import skips what is already there. ([#81])

### Changed

- The JSON export includes cycles. ([#82])

## [0.7.1] - 2026-10-30

Gets v0.7.0 to production. Updating a self-hosted copy needs nothing beyond what v0.7.0 asks.

### Fixed

- `pnpm run deploy` no longer stops when the Cloudflare API token may not manage R2. If the
  bucket for attached files already exists, as when it was made by hand, the deploy goes on with
  a warning; if it is missing, Cloudflare refuses the deploy and says so. ([#79])

## [0.7.0] - 2026-10-30

Everything a team moving from another tracker needs on its first day: dates and estimates,
sub-issues and relations, Markdown with attached files, filters and saved views, calendar, table
and timeline layouts, and imports from CSV, GitHub and Linear. Updating a self-hosted copy applies
migrations in each workspace's database, which run on their own; there is no D1 migration this
time. Attached files need R2: turn it on in the Cloudflare dashboard before updating, and
`pnpm run deploy` creates the bucket, or delete the `r2_buckets` lines from `wrangler.jsonc` to
run without attachments. ([#68], [#69])

### Added

- Start dates, due dates and estimates in points on issues. Lists and boards show the due date,
  in red once an open issue is overdue, and the issue page sets them (D and E). MCP's
  `create_issue` and `update_issue` take `start_date`, `due_date` and `estimate`. ([#63])
- Sub-issues: an issue can have a parent in any team, shown above its title, and lists its
  sub-issues with their progress under the description. Deleting a parent keeps its sub-issues as
  top-level issues. MCP takes and returns `parent`, and `get_issue` returns `subIssues`. ([#64])
- Relations between issues in any teams: blocks, duplicate of and related. The issue page lists
  them by kind, lists and boards mark a blocked issue, and an open duplicate offers "Close as
  duplicate". MCP has `link_issues` and `unlink_issues`. Relations send no webhook events yet.
  ([#66])
- Descriptions and comments are GitHub-flavored Markdown, and files of up to 25 MB can be pasted,
  dropped or picked into them. Files are kept in R2 and served only to members of the workspace.
  Images from other sites show as links, so opening an issue tells no one who read it. ([#68])
- Three more layouts for pages of issues: a calendar by due date, where dragging an issue to a day
  sets its due date ([#67]); a table with a column per property, editing in place, sorting and a
  choice of columns ([#73]); and a timeline from start to due date, where dragging a bar moves its
  dates ([#74]).
- One Filter menu for status, priority, assignee, project, labels, team and due date. The filters
  in force show as chips and live in the URL, and an issue created on a filtered page takes them,
  so it shows up there. ([#75])
- Saved views: filters and a layout under a name in the sidebar, shared with the workspace or
  personal. Changes on a view's page are saved into it or as a new view. Personal views are hidden
  from others in the app but, like everything in a workspace, are in each member's local copy.
  ([#76])
- Import issues in Settings > Import from a CSV file (Track's own export, or another tracker's by
  common column names), from GitHub Issues or from Linear, with their original creation dates. A
  GitHub token or Linear key goes from the browser to GitHub or Linear only. Running an import
  again skips what it already brought in. ([#70], [#71])
- Export a workspace or one team as CSV or JSON, in Settings > Export or from the command palette.
  ([#65])
- A new workspace starts with a team and a few issues that show you around, unless that box is
  unticked, and an empty workspace offers the same. ([#61])
- MCP: `create_project` and `update_project`. ([#62])

### Changed

- The sync protocol is at version 10, for the new fields and entities. Open tabs fetch their
  workspace again after the update. ([#63], [#64], [#66], [#76])
- `issue.create` and `comment.create` take an optional `createdAt`, which only admins may send and
  the server clamps to now. ([#70])

## [0.6.0] - 2026-10-30

Webhooks name each issue's labels. Updating a self-hosted copy needs no migration and no new
setting.

### Added

- Webhooks: each issue in an issue, comment or proposal event carries `labels`, a list of
  `{ id, name }` in the order of `labelIds`, with the names as of the event. A receiver can act on
  a label by its name instead of looking up its id. `labelIds` is unchanged. ([#56])

## [0.5.0] - 2026-10-29

Projects group issues from any team toward a goal, and what agents propose has a page of its own.
Updating a self-hosted copy applies a migration in each workspace's database, which runs on its
own; there is no D1 migration this time.

### Added

- Projects. A project groups issues from any team toward a goal, with a description, a status
  (planned, started, paused, completed or canceled), a lead, a target date and its progress: the
  issues done out of all that are not canceled. Projects have a list and a page with their issues
  as a list or a board, every issue has a Project property, and the command palette goes to them,
  creates them and sets them. People create and edit projects, admins delete them, and an admin
  can have an agent member only propose project changes. ([#53])
- MCP: `create_issue`, `update_issue` and `search_issues` take a `project`, by name or id, and
  `get_workspace` lists the projects. ([#53])
- A Proposals page lists the workspace's open proposals by issue, with a count in the sidebar, a
  filter by agent kept in the URL, and keys to move between them (J and K), accept (A) and dismiss
  (D). ([#52])
- Webhook events for proposals: `proposal.created`, `proposal.updated`, `proposal.accepted` and
  `proposal.dismissed`. An agent's own webhook is sent a person's decision on what it proposed,
  and not its own proposals. A new webhook leaves them off until they are chosen. ([#51])

### Changed

- The sync protocol is at version 6, for projects. Open tabs fetch their workspace again after
  the update. ([#53])

### Fixed

- A tab left open on an older version no longer keeps a tab opened after an update on
  "Loading…". Tabs now pick the one that holds the connection among tabs of the same version.
  ([#54])

## [0.4.0] - 2026-10-29

People stay in control of what agents do: an admin chooses which kinds of change each agent member
only proposes, and people accept or dismiss them. Updating a self-hosted copy applies a migration
in each workspace's database, which runs on its own; there is no D1 migration this time.

### Added

- Proposals. Under Settings, Agents, an admin picks for each agent the kinds of change it only
  proposes: title, description, status, closing (as Done or Canceled), priority, assignee and
  labels. The server holds those back, even on a new issue the agent creates, and shows them on
  the issue under "Proposed by agents" with Accept and Dismiss. Accepting makes the change as the
  person who accepted it, and the history notes which agent proposed it. An agent has one open
  proposal per field and issue, and agents never decide on proposals, their own included. An
  agent proposes nothing until an admin sets it up, so existing agents work as before. ([#49])
- MCP: `create_issue` and `update_issue` return what they proposed under `proposed`, so an
  agent knows the change waits for a person, and `get_issue` lists an issue's open proposals.
  ([#49])

### Changed

- The sync protocol is at version 5, for proposals. Open tabs fetch their workspace again after
  the update. ([#49])

## [0.3.0] - 2026-10-28

Agents that work on their own: they join a workspace under their own name, and webhooks tell them
about changes as they happen. Updating a self-hosted copy applies a new D1 migration (`pnpm run
deploy` does it) and a migration in each workspace's database, which runs on its own.

### Added

- Agent members. An admin creates one under Settings, Agents for an AI agent that works on its
  own, such as one that triages new issues. It joins the workspace with the new `agent` role,
  connects to MCP with a key instead of signing in, and reaches that one workspace only. It can do
  what members do and nothing only admins can, and everyone sees its changes as its own. ([#45])
- Webhooks. Admins add them under Settings, Webhooks: each change (an issue created, changed or
  deleted, a comment added, edited or deleted) is posted to a URL, signed per
  [Standard Webhooks](https://www.standardwebhooks.com), and retried for about 17 hours while the
  receiver fails. A webhook can be limited to one team, and one made for an agent is not sent the
  agent's own changes. Each workspace's Durable Object sends them, so there is no new binding to
  set up. ([#46])

### Changed

- The sync protocol is at version 4, for the new role. Open tabs fetch their workspace again
  after the update. ([#45])

## [0.2.0] - 2026-10-28

### Added

- Full-text search. The command palette (Ctrl+K) finds issues by words in their key, title,
  description or comments, offline and as you type, and shows where a description or comment
  matched. Typing an issue's key, such as `ENG-12`, puts that issue first. ([#42])
- Each workspace's database keeps a full-text index of its issues, which MCP's `search_issues`
  uses. A self-hosted copy builds the index for each workspace the first time it opens after the
  update, so there is nothing to run. ([#43])

### Changed

- `search_issues` matches the start of words in any field and returns the best matches first,
  where it used to match any part of the title. "auth" still finds "authentication", but
  "thentication" no longer does. ([#43])

### Fixed

- On the public demo, a returning visitor goes straight back to their workspace. ([#41])
- The demo counts new workspaces per network, so one IPv6 address can't get around the limit,
  and allows more of them. ([#39])

## [0.1.0] - 2026-10-28

The first release. It brings together everything from the alphas below: realtime sync with a
copy of each workspace on the device, offline use, issues with boards, labels, comments and
history, invitations and roles, email, an MCP server for AI agents, and self-hosting with one
deploy. Try it at [track-demo.gateweave.com](https://track-demo.gateweave.com).

Changes since 0.1.0-alpha.13:

### Added

- This changelog. Each release's GitHub notes match its entry here. ([#35])
- The README links the public demo. ([#37])

### Fixed

- `pnpm deploy:demo` built the top-level Worker instead of the demo's, because
  `apps/web/.env.demo` was ignored by Git. A test now checks every environment build. ([#36])

## [0.1.0-alpha.13] - 2026-10-28

### Added

- Track can run as a public demo, where each visitor gets a private sample workspace that is
  deleted a day later. It is a separate deployment, the `demo` environment in `wrangler.jsonc`,
  and the code does nothing where `TRACK_DEMO` is not `"1"`. Set `TRACK_DEMO=1` in `.dev.vars`
  to try it locally. ([#34])
- Performance budgets in CI: opening a 2,000-issue workspace from the local copy (1.5 s) and an
  edit reaching another person (100 ms). Run them with `pnpm test:perf`. ([#33])

### Changed

- Creating workspaces is limited to 10 a minute per client, since each one is a Durable Object.
  ([#34])
- `pnpm dev:seed` and the demo build the sample workspace from the same module. ([#34])

## [0.1.0-alpha.12] - 2026-10-28

### Security

- Sign-in, sign-up, password reset, invitation and OAuth limits are counted in a Durable Object
  per client address, so they hold across every isolate and location. Each also has an hourly
  allowance: sign-in attempts are held to 60 an hour per address. ([#32])
- Any one address gets at most 5 emails at once and 10 a day, whoever asks for them. ([#32])

Self-hosters: the deploy creates the new `RateLimiter` Durable Object on its own.

## [0.1.0-alpha.11] - 2026-10-28

### Added

- Self-hosting in one step: the "Deploy to Cloudflare" button works, and `pnpm run deploy`
  builds, applies D1 migrations and deploys, creating the database and session secret on a
  first run. A new guide, [docs/self-hosting.md](docs/self-hosting.md). ([#30])
- `pnpm wrangler …` runs the pinned Wrangler from the right directory. ([#30])
- End-to-end tests with Playwright: sign-up, realtime across tabs and people, working offline and
  signing out. Run them with `pnpm test:e2e`. ([#29])

### Changed

- `wrangler.jsonc` and `.dev.vars` live at the repository root. Contributors run
  `pnpm dev:setup` once to move their `.dev.vars`. ([#30])

## [0.1.0-alpha.10] - 2026-10-28

### Added

- Track starts with no connection. A service worker keeps the app's files, the workspace opens
  from the copy on your device, and edits made offline are sent once the server is reachable.
  An installed app starts on the workspace you used last. ([#28])

### Changed

- Signing out forgets the device's copies of your workspaces. ([#28])

### Fixed

- The Worker no longer logs an error on every cold start. ([#27])

## [0.1.0-alpha.9] - 2026-10-28

### Added

- Verified email addresses. When email is on, new accounts get a verification link, and joining
  a workspace takes a verified address. ([#26])
- The MCP `create_team` tool, for workspace admins. Reconnect your MCP client to see it. ([#25])

## [0.1.0-alpha.8] - 2026-10-28

### Added

- Email through Cloudflare Email Service, on once `EMAIL_FROM` is set: password reset, and
  invitations by email from admins with a verified address. ([#24])

## [0.1.0-alpha.7] - 2026-10-28

### Security

- Rate limiting is on in the deployed Worker. Better Auth enabled its limiter only when
  `NODE_ENV` was `production`, which a Worker never sets, so sign-in and password-reset attempts
  were unlimited. ([#23])

## [0.1.0-alpha.6] - 2026-10-28

### Added

- Pick labels when creating an issue, and filter lists and boards by label. The filter is kept
  in the URL. ([#21])

## [0.1.0-alpha.5] - 2026-10-28

### Fixed

- MCP tool results can gain fields without breaking agents that connected before an update.
  Agents connected before this release need to reconnect once. ([#20])

## [0.1.0-alpha.4] - 2026-10-28

### Added

- Comments and activity history on every issue. ([#19])
- MCP: `get_issue` returns comments, and `add_comment` lets agents comment as you. ([#19])

### Changed

- Protocol version 3: clients re-sync once after updating. ([#19])

## [0.1.0-alpha.3] - 2026-10-27

### Fixed

- MCP requests with a token failed with error 1101, because the server fetched its own signing
  keys over the network. Bad tokens now get a 401 instead of a 500. ([#18])

## [0.1.0-alpha.2] - 2026-10-27

### Added

- Workspace-wide labels with colors, on the issue page (`L`), lists and boards, and in
  Settings › Labels. ([#17])
- MCP: agents can create labels, label issues and search by label. ([#17])

### Changed

- Protocol version 2: open tabs reload and re-sync once. ([#17])

## [0.1.0-alpha.1] - 2026-10-27

The first pre-release.

### Added

- Realtime sync: one Durable Object per workspace, a local IndexedDB replica, optimistic edits
  that survive reloads and offline periods, and field-level merging of concurrent edits.
- Accounts and workspaces with Better Auth: roles, invitation links and member management.
- Issue lists, boards with drag and drop, the issue page, a command palette and keyboard
  shortcuts.
- Installable as an app.
- An MCP server at `/mcp`: AI agents sign in with your approval, then search, read, create and
  update issues. ([#15])

[0.39.3]: https://github.com/gateweavehq/track/releases/tag/v0.39.3
[0.39.2]: https://github.com/gateweavehq/track/releases/tag/v0.39.2
[0.39.1]: https://github.com/gateweavehq/track/releases/tag/v0.39.1
[0.39.0]: https://github.com/gateweavehq/track/releases/tag/v0.39.0
[0.38.0]: https://github.com/gateweavehq/track/releases/tag/v0.38.0
[0.37.0]: https://github.com/gateweavehq/track/releases/tag/v0.37.0
[0.36.0]: https://github.com/gateweavehq/track/releases/tag/v0.36.0
[0.35.4]: https://github.com/gateweavehq/track/releases/tag/v0.35.4
[0.35.3]: https://github.com/gateweavehq/track/releases/tag/v0.35.3
[0.35.2]: https://github.com/gateweavehq/track/releases/tag/v0.35.2
[0.35.1]: https://github.com/gateweavehq/track/releases/tag/v0.35.1
[0.35.0]: https://github.com/gateweavehq/track/releases/tag/v0.35.0
[0.34.1]: https://github.com/gateweavehq/track/releases/tag/v0.34.1
[0.34.0]: https://github.com/gateweavehq/track/releases/tag/v0.34.0
[0.33.0]: https://github.com/gateweavehq/track/releases/tag/v0.33.0
[0.32.0]: https://github.com/gateweavehq/track/releases/tag/v0.32.0
[0.31.0]: https://github.com/gateweavehq/track/releases/tag/v0.31.0
[0.30.7]: https://github.com/gateweavehq/track/releases/tag/v0.30.7
[0.30.6]: https://github.com/gateweavehq/track/releases/tag/v0.30.6
[0.30.5]: https://github.com/gateweavehq/track/releases/tag/v0.30.5
[0.30.4]: https://github.com/gateweavehq/track/releases/tag/v0.30.4
[0.30.3]: https://github.com/gateweavehq/track/releases/tag/v0.30.3
[0.30.2]: https://github.com/gateweavehq/track/releases/tag/v0.30.2
[0.30.1]: https://github.com/gateweavehq/track/releases/tag/v0.30.1
[0.30.0]: https://github.com/gateweavehq/track/releases/tag/v0.30.0
[0.29.5]: https://github.com/gateweavehq/track/releases/tag/v0.29.5
[0.29.4]: https://github.com/gateweavehq/track/releases/tag/v0.29.4
[0.29.3]: https://github.com/gateweavehq/track/releases/tag/v0.29.3
[0.29.2]: https://github.com/gateweavehq/track/releases/tag/v0.29.2
[0.29.1]: https://github.com/gateweavehq/track/releases/tag/v0.29.1
[0.29.0]: https://github.com/gateweavehq/track/releases/tag/v0.29.0
[0.28.3]: https://github.com/gateweavehq/track/releases/tag/v0.28.3
[0.28.2]: https://github.com/gateweavehq/track/releases/tag/v0.28.2
[0.28.1]: https://github.com/gateweavehq/track/releases/tag/v0.28.1
[0.28.0]: https://github.com/gateweavehq/track/releases/tag/v0.28.0
[0.27.0]: https://github.com/gateweavehq/track/releases/tag/v0.27.0
[0.26.6]: https://github.com/gateweavehq/track/releases/tag/v0.26.6
[0.26.5]: https://github.com/gateweavehq/track/releases/tag/v0.26.5
[0.26.4]: https://github.com/gateweavehq/track/releases/tag/v0.26.4
[0.26.3]: https://github.com/gateweavehq/track/releases/tag/v0.26.3
[0.26.2]: https://github.com/gateweavehq/track/releases/tag/v0.26.2
[0.26.1]: https://github.com/gateweavehq/track/releases/tag/v0.26.1
[0.26.0]: https://github.com/gateweavehq/track/releases/tag/v0.26.0
[0.25.0]: https://github.com/gateweavehq/track/releases/tag/v0.25.0
[0.24.0]: https://github.com/gateweavehq/track/releases/tag/v0.24.0
[0.23.0]: https://github.com/gateweavehq/track/releases/tag/v0.23.0
[0.22.0]: https://github.com/gateweavehq/track/releases/tag/v0.22.0
[0.21.1]: https://github.com/gateweavehq/track/releases/tag/v0.21.1
[0.21.0]: https://github.com/gateweavehq/track/releases/tag/v0.21.0
[0.20.1]: https://github.com/gateweavehq/track/releases/tag/v0.20.1
[0.20.0]: https://github.com/gateweavehq/track/releases/tag/v0.20.0
[0.19.0]: https://github.com/gateweavehq/track/releases/tag/v0.19.0
[0.18.0]: https://github.com/gateweavehq/track/releases/tag/v0.18.0
[0.17.0]: https://github.com/gateweavehq/track/releases/tag/v0.17.0
[0.16.0]: https://github.com/gateweavehq/track/releases/tag/v0.16.0
[0.15.0]: https://github.com/gateweavehq/track/releases/tag/v0.15.0
[0.14.1]: https://github.com/gateweavehq/track/releases/tag/v0.14.1
[0.14.0]: https://github.com/gateweavehq/track/releases/tag/v0.14.0
[0.13.1]: https://github.com/gateweavehq/track/releases/tag/v0.13.1
[0.13.0]: https://github.com/gateweavehq/track/releases/tag/v0.13.0
[0.12.0]: https://github.com/gateweavehq/track/releases/tag/v0.12.0
[0.11.0]: https://github.com/gateweavehq/track/releases/tag/v0.11.0
[0.10.0]: https://github.com/gateweavehq/track/releases/tag/v0.10.0
[0.9.0]: https://github.com/gateweavehq/track/releases/tag/v0.9.0
[0.8.0]: https://github.com/gateweavehq/track/releases/tag/v0.8.0
[0.7.1]: https://github.com/gateweavehq/track/releases/tag/v0.7.1
[0.7.0]: https://github.com/gateweavehq/track/releases/tag/v0.7.0
[0.6.0]: https://github.com/gateweavehq/track/releases/tag/v0.6.0
[0.5.0]: https://github.com/gateweavehq/track/releases/tag/v0.5.0
[0.4.0]: https://github.com/gateweavehq/track/releases/tag/v0.4.0
[0.3.0]: https://github.com/gateweavehq/track/releases/tag/v0.3.0
[0.2.0]: https://github.com/gateweavehq/track/releases/tag/v0.2.0
[0.1.0]: https://github.com/gateweavehq/track/releases/tag/v0.1.0
[0.1.0-alpha.13]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.13
[0.1.0-alpha.12]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.12
[0.1.0-alpha.11]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.11
[0.1.0-alpha.10]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.10
[0.1.0-alpha.9]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.9
[0.1.0-alpha.8]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.8
[0.1.0-alpha.7]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.7
[0.1.0-alpha.6]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.6
[0.1.0-alpha.5]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.5
[0.1.0-alpha.4]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.4
[0.1.0-alpha.3]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.3
[0.1.0-alpha.2]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.2
[0.1.0-alpha.1]: https://github.com/gateweavehq/track/releases/tag/v0.1.0-alpha.1
[#286]: https://github.com/gateweavehq/track/pull/286
[#297]: https://github.com/gateweavehq/track/pull/297
[#300]: https://github.com/gateweavehq/track/pull/300
[#302]: https://github.com/gateweavehq/track/pull/302
[#303]: https://github.com/gateweavehq/track/pull/303
[#305]: https://github.com/gateweavehq/track/pull/305
[#306]: https://github.com/gateweavehq/track/pull/306
[#308]: https://github.com/gateweavehq/track/pull/308
[#309]: https://github.com/gateweavehq/track/pull/309
[#310]: https://github.com/gateweavehq/track/pull/310
[#311]: https://github.com/gateweavehq/track/pull/311
[#313]: https://github.com/gateweavehq/track/pull/313
[#314]: https://github.com/gateweavehq/track/pull/314
[#316]: https://github.com/gateweavehq/track/pull/316
[#320]: https://github.com/gateweavehq/track/pull/320
[#322]: https://github.com/gateweavehq/track/pull/322
[#324]: https://github.com/gateweavehq/track/pull/324
[#327]: https://github.com/gateweavehq/track/pull/327
[#329]: https://github.com/gateweavehq/track/pull/329
[#295]: https://github.com/gateweavehq/track/pull/295
[#294]: https://github.com/gateweavehq/track/pull/294
[#293]: https://github.com/gateweavehq/track/pull/293
[#292]: https://github.com/gateweavehq/track/pull/292
[#290]: https://github.com/gateweavehq/track/pull/290
[#288]: https://github.com/gateweavehq/track/pull/288
[#284]: https://github.com/gateweavehq/track/pull/284
[#283]: https://github.com/gateweavehq/track/pull/283
[#281]: https://github.com/gateweavehq/track/pull/281
[#280]: https://github.com/gateweavehq/track/pull/280
[#279]: https://github.com/gateweavehq/track/pull/279
[#277]: https://github.com/gateweavehq/track/pull/277
[#276]: https://github.com/gateweavehq/track/pull/276
[#274]: https://github.com/gateweavehq/track/pull/274
[#272]: https://github.com/gateweavehq/track/pull/272
[#269]: https://github.com/gateweavehq/track/pull/269
[#266]: https://github.com/gateweavehq/track/pull/266
[#265]: https://github.com/gateweavehq/track/pull/265
[#263]: https://github.com/gateweavehq/track/pull/263
[#258]: https://github.com/gateweavehq/track/pull/258
[#256]: https://github.com/gateweavehq/track/pull/256
[#255]: https://github.com/gateweavehq/track/pull/255
[#250]: https://github.com/gateweavehq/track/pull/250
[#249]: https://github.com/gateweavehq/track/pull/249
[#247]: https://github.com/gateweavehq/track/pull/247
[#245]: https://github.com/gateweavehq/track/pull/245
[#244]: https://github.com/gateweavehq/track/pull/244
[#242]: https://github.com/gateweavehq/track/pull/242
[#240]: https://github.com/gateweavehq/track/pull/240
[#238]: https://github.com/gateweavehq/track/pull/238
[#236]: https://github.com/gateweavehq/track/pull/236
[#234]: https://github.com/gateweavehq/track/pull/234
[#229]: https://github.com/gateweavehq/track/pull/229
[#227]: https://github.com/gateweavehq/track/pull/227
[#226]: https://github.com/gateweavehq/track/pull/226
[#224]: https://github.com/gateweavehq/track/pull/224
[#222]: https://github.com/gateweavehq/track/pull/222
[#221]: https://github.com/gateweavehq/track/pull/221
[#219]: https://github.com/gateweavehq/track/pull/219
[#218]: https://github.com/gateweavehq/track/pull/218
[#215]: https://github.com/gateweavehq/track/pull/215
[#214]: https://github.com/gateweavehq/track/pull/214
[#213]: https://github.com/gateweavehq/track/pull/213
[#15]: https://github.com/gateweavehq/track/pull/15
[#17]: https://github.com/gateweavehq/track/pull/17
[#18]: https://github.com/gateweavehq/track/pull/18
[#19]: https://github.com/gateweavehq/track/pull/19
[#20]: https://github.com/gateweavehq/track/pull/20
[#21]: https://github.com/gateweavehq/track/pull/21
[#23]: https://github.com/gateweavehq/track/pull/23
[#24]: https://github.com/gateweavehq/track/pull/24
[#25]: https://github.com/gateweavehq/track/pull/25
[#26]: https://github.com/gateweavehq/track/pull/26
[#27]: https://github.com/gateweavehq/track/pull/27
[#28]: https://github.com/gateweavehq/track/pull/28
[#29]: https://github.com/gateweavehq/track/pull/29
[#30]: https://github.com/gateweavehq/track/pull/30
[#32]: https://github.com/gateweavehq/track/pull/32
[#33]: https://github.com/gateweavehq/track/pull/33
[#34]: https://github.com/gateweavehq/track/pull/34
[#35]: https://github.com/gateweavehq/track/pull/35
[#36]: https://github.com/gateweavehq/track/pull/36
[#37]: https://github.com/gateweavehq/track/pull/37
[#39]: https://github.com/gateweavehq/track/pull/39
[#41]: https://github.com/gateweavehq/track/pull/41
[#42]: https://github.com/gateweavehq/track/pull/42
[#43]: https://github.com/gateweavehq/track/pull/43
[#45]: https://github.com/gateweavehq/track/pull/45
[#46]: https://github.com/gateweavehq/track/pull/46
[#49]: https://github.com/gateweavehq/track/pull/49
[#51]: https://github.com/gateweavehq/track/pull/51
[#52]: https://github.com/gateweavehq/track/pull/52
[#53]: https://github.com/gateweavehq/track/pull/53
[#54]: https://github.com/gateweavehq/track/pull/54
[#56]: https://github.com/gateweavehq/track/pull/56
[#61]: https://github.com/gateweavehq/track/pull/61
[#62]: https://github.com/gateweavehq/track/pull/62
[#63]: https://github.com/gateweavehq/track/pull/63
[#64]: https://github.com/gateweavehq/track/pull/64
[#65]: https://github.com/gateweavehq/track/pull/65
[#66]: https://github.com/gateweavehq/track/pull/66
[#67]: https://github.com/gateweavehq/track/pull/67
[#68]: https://github.com/gateweavehq/track/pull/68
[#69]: https://github.com/gateweavehq/track/pull/69
[#70]: https://github.com/gateweavehq/track/pull/70
[#71]: https://github.com/gateweavehq/track/pull/71
[#73]: https://github.com/gateweavehq/track/pull/73
[#74]: https://github.com/gateweavehq/track/pull/74
[#75]: https://github.com/gateweavehq/track/pull/75
[#76]: https://github.com/gateweavehq/track/pull/76
[#78]: https://github.com/gateweavehq/track/pull/78
[#79]: https://github.com/gateweavehq/track/pull/79
[#81]: https://github.com/gateweavehq/track/pull/81
[#82]: https://github.com/gateweavehq/track/pull/82
[#85]: https://github.com/gateweavehq/track/pull/85
[#86]: https://github.com/gateweavehq/track/pull/86
[#88]: https://github.com/gateweavehq/track/pull/88
[#89]: https://github.com/gateweavehq/track/pull/89
[#91]: https://github.com/gateweavehq/track/pull/91
[#93]: https://github.com/gateweavehq/track/pull/93
[#95]: https://github.com/gateweavehq/track/pull/95
[#97]: https://github.com/gateweavehq/track/pull/97
[#98]: https://github.com/gateweavehq/track/pull/98
[#100]: https://github.com/gateweavehq/track/pull/100
[#102]: https://github.com/gateweavehq/track/pull/102
[#103]: https://github.com/gateweavehq/track/pull/103
[#105]: https://github.com/gateweavehq/track/pull/105
[#107]: https://github.com/gateweavehq/track/pull/107
[#110]: https://github.com/gateweavehq/track/pull/110
[#111]: https://github.com/gateweavehq/track/pull/111
[#112]: https://github.com/gateweavehq/track/pull/112
[#109]: https://github.com/gateweavehq/track/pull/109
[#114]: https://github.com/gateweavehq/track/pull/114
[#116]: https://github.com/gateweavehq/track/pull/116
[#117]: https://github.com/gateweavehq/track/pull/117
[#118]: https://github.com/gateweavehq/track/pull/118
[#119]: https://github.com/gateweavehq/track/pull/119
[#123]: https://github.com/gateweavehq/track/pull/123
[#124]: https://github.com/gateweavehq/track/pull/124
[#125]: https://github.com/gateweavehq/track/pull/125
[#126]: https://github.com/gateweavehq/track/pull/126
[#128]: https://github.com/gateweavehq/track/pull/128
[#129]: https://github.com/gateweavehq/track/pull/129
[#130]: https://github.com/gateweavehq/track/pull/130
[#133]: https://github.com/gateweavehq/track/pull/133
[#134]: https://github.com/gateweavehq/track/pull/134
[#131]: https://github.com/gateweavehq/track/pull/131
[#138]: https://github.com/gateweavehq/track/pull/138
[#141]: https://github.com/gateweavehq/track/pull/141
[#145]: https://github.com/gateweavehq/track/pull/145
[#148]: https://github.com/gateweavehq/track/pull/148
[#149]: https://github.com/gateweavehq/track/pull/149
[#150]: https://github.com/gateweavehq/track/pull/150
[#151]: https://github.com/gateweavehq/track/pull/151
[#152]: https://github.com/gateweavehq/track/pull/152
[#153]: https://github.com/gateweavehq/track/pull/153
[#154]: https://github.com/gateweavehq/track/pull/154
[#156]: https://github.com/gateweavehq/track/pull/156
[#157]: https://github.com/gateweavehq/track/pull/157
[#159]: https://github.com/gateweavehq/track/pull/159
[#163]: https://github.com/gateweavehq/track/pull/163
[#164]: https://github.com/gateweavehq/track/pull/164
[#161]: https://github.com/gateweavehq/track/pull/161
[#166]: https://github.com/gateweavehq/track/pull/166
[#168]: https://github.com/gateweavehq/track/pull/168
[#169]: https://github.com/gateweavehq/track/pull/169
[#171]: https://github.com/gateweavehq/track/pull/171
[#172]: https://github.com/gateweavehq/track/pull/172
[#173]: https://github.com/gateweavehq/track/pull/173
[#174]: https://github.com/gateweavehq/track/pull/174
[#175]: https://github.com/gateweavehq/track/pull/175
[#176]: https://github.com/gateweavehq/track/pull/176
[#177]: https://github.com/gateweavehq/track/pull/177
[#179]: https://github.com/gateweavehq/track/pull/179
[#180]: https://github.com/gateweavehq/track/pull/180
[#183]: https://github.com/gateweavehq/track/pull/183
[#184]: https://github.com/gateweavehq/track/pull/184
[#187]: https://github.com/gateweavehq/track/pull/187
[#188]: https://github.com/gateweavehq/track/pull/188
[#190]: https://github.com/gateweavehq/track/pull/190
[#191]: https://github.com/gateweavehq/track/pull/191
[#192]: https://github.com/gateweavehq/track/pull/192
[#194]: https://github.com/gateweavehq/track/pull/194
[#196]: https://github.com/gateweavehq/track/pull/196
[#209]: https://github.com/gateweavehq/track/pull/209
[#207]: https://github.com/gateweavehq/track/pull/207
[#205]: https://github.com/gateweavehq/track/pull/205
[#203]: https://github.com/gateweavehq/track/pull/203
[#201]: https://github.com/gateweavehq/track/pull/201
[#198]: https://github.com/gateweavehq/track/pull/198
