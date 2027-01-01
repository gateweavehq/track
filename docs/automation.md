# Automate work in Track

Use **Rules** when a Track issue is created, changes or receives a comment. Use a **Source**
when an external workflow should report an alert that can file an issue in Track.

## Preview a Track rule

1. As a workspace owner or admin, open **Settings → Rules**. Under **Start from a recipe**,
   choose **Triage new issues** or **Prioritize labelled bugs**. For example, the bug recipe
   sets priority to **Urgent** when an issue's labels change and it has the bug label you pick.
2. Fill in the recipe's choices, or select **Create rule** to start from scratch. Under **When**,
   choose **An issue is created**, **An issue changes** or **Someone comments**. For
   **An issue changes**, select the fields to watch. Leave them all unchecked to match any
   issue update. Add any conditions and the actions to take when they all hold.
3. Under **Preview on a current issue**, pick a recent issue from **Issue**. For an update
   trigger, select the fields to simulate under **In this preview, these fields changed**.
   Select **Who acted** if the draft needs an actor.
4. Click **Preview rule** to see whether the draft matches, which conditions hold and what
   actions it would take, including any invalid actions. Preview reads one issue as it is
   now and writes nothing. Click **Create rule** (or **Save** when editing) to use the rule
   on future changes.

## Set up a source

Use a test workspace or a self-hosted test deployment. The public demo refuses source events.

1. As a workspace owner or admin, open **Settings → Sources → Add source**. Give the source
   a **Name**, set **Product** to `other`, choose the destination **Team**, and set
   **Lowest severity** to `high` for these examples. An eligible open alert files into
   the team's first status, so choose a team whose first status is open.
2. To test automatic issue closure, check **Close when cleared** and use a team with a
   completed status. Leave **Link origins (one per line)** blank for these examples.
3. Click **Create source** and copy the **Source key** when shown. Track shows it once.
   Each key is scoped to its source. Store it in the workflow's private credential or
   authorization settings and keep it out of the payload, URL, and anything you share or export.

Then build one of these templates in the vendor's editor:

- [n8n: report a missed backup from a manual workflow](automation/n8n.md)
- [Zapier: report a stock alert from a Google Sheets row](automation/zapier.md)
- [Make: report a failed report delivery from an on-demand scenario](automation/make.md)

## Send and check an alert

Send a `POST` to your Track origin followed by `/api/events`, for example
`https://track.example.com/api/events`. Set `Authorization: Bearer <source-key>` privately
and send JSON with `Content-Type: application/json`.

Build the body from explicitly selected fields. An alert requires `key`, `state`
(`open`, `cleared` or `dismissed`), `sentAt`, `title` and `severity`. The templates also
set `kind` to `alert` and include `body`. You can add `type` or `subject` if needed.
Track retains an optional `url` only when its origin matches a configured link origin.

Use one stable `key` per alert within a source. Stamp each new change with its event time
in ISO 8601 with a timezone and millisecond precision, such as `2026-11-29T10:00:00.000Z`.
Replace the sample timestamp with the current time for the first test. Retry an event with
the same key and timestamp. Send a clear with the same key and a fresh, later timestamp.
Track keeps the current state when a retry or older event arrives.

- **200** returns `state`, `filed`, and `issue`, which is an object with `key` and `url`
  or `null` if there is no linked issue. Some responses include a `reason`. The open and
  its retry should link to the same issue. A newer clear should return `state: "cleared"`.
  If **Close when cleared** is enabled, Track moves an issue still in backlog or an
  unstarted status to the team's first completed status, if it has one.
- **400** returns `{"error":"invalid_event"}`. Check the JSON field names, values, size
  and timestamp.
- **404** returns `{"error":"not_found"}`. Check the Track origin, source key and whether
  the source still exists and is active.
- **429** returns `{"error":"too_many_requests"}`. **503** returns `{"error":"try_again"}`.
  For either, wait the number of seconds in `Retry-After` before resending the same event.

When you finish testing, deactivate the test source so its key stops being accepted.

## Post a status board

A program that runs on its own — a nightly import, a deploy pipeline, a watcher — can say what
it is doing on the workspace's overview as a status board. A board is posted whole and replaced
whole: the program posts again after each step, and the overview shows the board's time in
words, saying plainly when nothing has posted it for over half an hour.

1. As a workspace owner or admin, open **Settings → Status keys → New key** and copy the key
   when shown. Track shows it once. Store it in the program's private configuration, out of the
   board's content, the URL and anything you share. If a key leaks, remove it there and make
   another; posts with it stop at once.
2. Send a `POST` to your Track origin followed by `/api/v1/status-boards/<board>`, for example
   `https://track.example.com/api/v1/status-boards/nightly-import`. The name in the path is the
   program's own: letters, digits, `-` and `_`, at most 64 long. Posting the same name again
   replaces that board, so one program uses one stable name per board and never names another
   program's board. Set `Authorization: Bearer <status-key>` privately and send JSON with
   `Content-Type: application/json`:

```json
{
	"title": "Nightly import",
	"asOf": 1767225600000,
	"sections": [
		{
			"title": "Steps",
			"rows": [
				{ "state": "ok", "title": "Read the feed" },
				{
					"state": "attention",
					"title": "Write the rows",
					"detail": "Twelve rows refused",
					"href": "https://runner.example.com/jobs/41",
					"since": 1767225000000
				}
			]
		}
	]
}
```

The optional top-level `lang` field accepts `"en"` (default) or `"tr"`. It sets the language of
the state labels, times, buttons and stale warning on this board only. Posted text stays as written.
Other values return HTTP 400 (`invalid_board`). Workspace exports and imports preserve the setting.

`asOf` and `since` are milliseconds since the epoch. `state` is one of `ok`, `working`,
`waiting`, `attention`; rows needing attention show first, and state is a word, never a colour
alone. A row's `href` must be an https address. A board holds at most 6 sections of at most 40
rows; titles at most 120 characters, a detail at most 300, the whole body at most 64 KiB. Text
shows as plain text, never as Markdown or HTML. A workspace holds at most 8 boards.

- **200** returns `{"ok": true}`. The board is on the overview at once.
- **400** returns `{"error": "invalid_board"}` or `{"error": "invalid_json"}`. Check the field
  names, the state words, the lengths and the links.
- **404** returns `{"error": "not_found"}`. Check the Track origin, the key and the board name.
- **409** returns `{"error": "board_limit"}`: the workspace's 8 boards are in use and the name
  is new. A member with admin rights removes one on the overview, or post to a name in use.
- **413** returns `{"error": "body_too_large"}`: the body passed 64 KiB.
- **503** returns `{"error": "try_again"}`. Wait the seconds in `Retry-After` and send again.

Boards travel with the workspace: a backup, a move and an export that reads the workspace's
database include them, and deleting the workspace removes them, as they are rows of its own
database and nothing else.
