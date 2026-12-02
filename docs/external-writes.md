# External writes: effect-bound approvals

Track's external MCP facade is read-only. This document is the design gate for the first write.
It adds no tools, endpoints, or enabled action classes.
It applies to every product that exposes work to an external AI client; Track is the first
implementation because creating an issue is useful, reversible and destroys nothing.

## The invariant

An OAuth grant proves which person authenticated and which client connects. It does **not** prove
that the person approved the exact write the client is about to make. An external client is a
semi-trusted, prompt-injectable execution environment: text it reads can influence what it asks
the server to do. A broad `write` scope is therefore not enough.

Every external write must execute under one approval that binds all of these, checked again at
execution time:

- the workspace;
- the acting person;
- the OAuth client and the exact consent under which its token was issued;
- the action class;
- the normalized payload hash;
- an expiry measured in minutes; and
- one-time consumption.

Consent is per effect. It is never blanket write access for a token.

## Trust boundary

The product UI is the only approval surface. It renders the server's normalized effect. A
product session authenticated as the bound person is required to approve or refuse. An MCP
token or a client's account of what the person saw cannot record a decision.

The person can always take back the client's OAuth grant. That revocation is broader than one
approval: it ends the token and marks every still-pending approval for that exact consent as
revoked in the same control-plane transaction.

## Roles in the design

- **External MCP facade** receives typed propose and execute calls. It never accepts raw operator
  mutations or arbitrary SQL-like input.
- **Product control plane** stores approvals, quotas and audit rows. In Track this is the D1
  identity/control database, because OAuth clients and consents already live there.
- **Workspace execution object** applies the effect. In Track this is the workspace Durable
  Object; in Agents it is the registry object that owns the workspace's runs.
- **Product UI** renders the exact effect and records the person's decision.

No external write crosses products in one approval. A task that must create an issue and start an
agent needs two explicit approvals, one in each product.

## Action classes

An action class is a narrow, versioned write contract. It is not a mirror of the internal
mutation API. The first and only initial class is `track.create_issue`.

`track.create_issue` accepts only:

| Field         | Rule                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------ |
| `team`        | One existing team key in the approved workspace                                            |
| `title`       | Unicode text, 1-300 characters, no control characters other than tab and newline           |
| `description` | Markdown text, at most 20,000 characters, no control characters other than tab and newline |
| `priority`    | Optional; one of Track's existing priority names, defaulting to `none`                      |
| `labels`      | Optional; at most 10 existing label names, duplicates removed in first-seen order          |
| `intake`      | Optional boolean, materialized as `false` when omitted                                     |

The first slice deliberately has no parent, assignee, project, dates, estimates, custom workflow
state, file upload, comment, edit, delete, merge or status transition. Track resolves and shows
the team's initial status even though the client cannot choose it. Other actions require their
own classes and approvals.

### Track transaction boundary

The first class creates one issue or intake request and its ordinary internal records, including
the workspace sync log, search index and correlated audit activity. Track's general mutation
path can run rules, send notifications and queue webhooks on issue creation. This class uses a
restricted workspace mutation path that shares issue validation and persistence where possible
and skips rule execution, inbox and email notifications, webhook scheduling and other automation
fanout. In particular, it cannot create linked issues or start an agent through an issue event.
These restrictions apply equally to replays. Broader automation requires a separate proposal
whose consequences can be displayed and approved.

Later classes are considered in this order:

1. `track.create_issue`.
2. `agents.start_task`, only after the first class has passed its staging evidence. Its approval
   must show the task, selected agent and budget implication.

These must never use this path regardless of approval: social publishing or replies, credential
rotation, provider or legal-review policy changes, deployment, token management, billing changes,
workspace membership changes and destructive deletes.

## Tools

Each product exposes typed tools only for its own action classes. For the first class:

- `track_propose_create_issue` with `proposal_key` and the action payload;
- `track_execute_approved_effect` with `approval_id` and `execution_key`;
- `track_get_effect_approval` with `approval_id`, returning state and non-secret metadata.

The list of pending approvals is product UI data, not an external tool. The client receives the
approval id and URL from the proposal response, but the person decides in the product.

Both keys are client-supplied idempotency keys of 8–128 ASCII characters. Each key is unique
within its operation and the tuple of workspace, acting person, OAuth client, exact consent and
action class. Authorize the current caller for this entire tuple before any lookup can return
approval data, a result or a conflict. An approval id or key on its own grants no access.

For that same authorized tuple, a proposal replay returns the original approval for the same
canonical request. Compare the hash of the validated client input before resolving mutable
references, so a replay cannot replace the original targets. An execution replay must match the
original execution key, approval id and bound hash. It returns the stored state or outcome
without creating a second effect. A key reused for another request or approval is
`idempotency_conflict`. A consumed approval called with a new execution key is `consumed`.

## Normalization and hashing

Normalization happens before the person consents and the normalized payload is what executes.
It must be deterministic and independent of JSON serialization order.

1. Validate with a strict schema. Unknown fields are rejected.
2. Resolve names in the authorized workspace to a stable team id, stable label ids and the
   team's live initial status key. Include the team key and name, each label's name, and the
   status key, name and category in the stored payload. The status key is scoped to the bound
   team. Resolve each reference unambiguously and deduplicate labels by resolved id in
   first-seen order.
3. Materialize every default, including the resolved status, empty labels, `none` priority and
   `false` intake. Validate enum values and bounded lengths.
4. Preserve user text exactly. Do not trim, collapse, rewrite or “improve” it. The approved text
   must be the executed text. JSON string equivalence and Unicode are handled by the transport;
   the server does not apply semantic rewriting.
5. Canonicalize as JSON with object keys sorted recursively, no insignificant whitespace, arrays
   in their semantic order after documented deterministic deduplication, and numbers in canonical
   JSON form.

The effect hash is SHA-256 over canonical JSON of:

```json
{
	"schema": "external-effect-v1",
	"workspace": "<workspace id>",
	"action_class": "track.create_issue",
	"payload": {}
}
```

The hash covers both the stable targets and the exact names shown to the person. The separate
approval columns for person, client, consent, expiry and state also bind the effect.

## Approval record

The control-plane table is logically:

| Column                                      | Meaning                                                                                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                        | Random approval id, shown to the person and client                                                                                     |
| `workspace_id`                              | Exact workspace the effect may touch                                                                                                   |
| `person_user_id`                            | Exact token subject and person who must approve                                                                                        |
| `oauth_client_id`                           | Public OAuth client id; never a secret                                                                                                 |
| `oauth_consent_id`                          | Exact consent instance under which the token was issued; stored as a value, not a foreign key, because revocation deletes consent rows |
| `action_class`                              | Narrow class such as `track.create_issue`                                                                                              |
| `payload_json`                              | Canonical normalized payload, bounded at 64 KiB                                                                                        |
| `payload_hash`                              | 64 lowercase hex characters                                                                                                            |
| `proposal_key`                              | Client proposal idempotency key                                                                                                        |
| `proposal_request_hash`                     | Hash of the canonical client input before resolving workspace references                                                               |
| `execution_key`                             | First client execution idempotency key, once supplied                                                                                  |
| `enable_generation`                         | Workspace action-class enable generation under which approval was requested                                                            |
| `correlation_id`                            | Random id shared by proposal, consent, execution, audit and downstream write                                                           |
| `state`                                     | `proposed`, `approved`, `refused`, `expired`, `revoked`, `executing`, `consumed` or `failed`                                           |
| `expires_at`                                | Fifteen minutes after creation for the first class                                                                                     |
| `decided_at`, `executing_at`, `consumed_at` | State timestamps                                                                                                                       |
| `failure_code`                              | Typed terminal failure, when present                                                                                                   |
| `execution_ref`                             | Created object's stable reference, for example the issue key, without secrets                                                          |
| `created_at`, `updated_at`                  | Audit timestamps                                                                                                                       |

Indexes cover pending approvals by person and workspace, execution by id, independently unique
proposal and execution keys within the caller tuple, and revocation by exact consent. Approval
payload listings are visible only to the bound person in the workspace with a live grant and
current permission. Show the exact effect without exposing credentials. The schema has no
credential fields, and the server must never add provider tokens or session material to a
normalized payload.

## State machine

```text
proposed --approve--> approved --claim--> executing --success--> consumed
    |                    |                     \--failure--> failed
    |                    \--expiry or revocation--> expired or revoked
    \--refusal, expiry or revocation--> refused, expired or revoked
```

- `proposed`: created and waiting for the person.
- `approved`: the person approved the exact hash before expiry.
- `refused`: terminal; the person refused.
- `expired`: terminal; approval did not complete or execution did not claim the effect in time.
- `revoked`: terminal; the exact OAuth consent was taken back before execution was claimed.
- `executing`: one execution attempt owns the approval. It is reconciliation state, not proof
  that the downstream write happened.
- `consumed`: terminal; the workspace object recorded exactly one successful effect.
- `failed`: terminal; the workspace object proved it made no write and returned a typed terminal
  failure, such as a label that no longer exists.

Only an `approved`, unexpired record can be claimed. The token must bind the same person,
client, workspace, and live consent, and the recomputed payload hash must equal the stored hash.
An executing record can proceed only under that recorded claim and enable generation. Any
mismatch is a typed refusal.

## Exactly-once across D1 and a workspace object

The control plane and workspace object are different strongly consistent stores, so one database
transaction cannot span approval consumption and issue creation. The design therefore makes the
workspace object's inbox the authority for write uniqueness and uses a replayable two-step commit.

1. The control plane atomically checks workspace, person, client, exact live consent, current
   permission, action class, hash, expiry, enable generation and quotas. The same conditional
   transaction claims the `approved` record as `executing` and records the first execution key.
2. The control plane passes the bound claim, including the normalized payload, hash, approval id,
   correlation id and generation, to the workspace object's internal entry point. The external
   client supplies only the approval id and execution key and cannot construct a workspace claim.
3. In one workspace-object SQLite transaction, verify the claim's workspace and hash. An
   existing inbox outcome for that approval id and hash is returned without writing again.
   An absent outcome requires an unexpired claim, the current enable generation, current
   permission and the exact bound targets. Then commit the issue, its allowed internal records
   and the execution-inbox success outcome together. Return the created issue key. Report a
   terminal refusal only after proving that no issue changed and storing the refusal as the
   inbox outcome for that approval id.
4. The control plane records the inbox outcome as `consumed` with its reference, or as `failed`
   with its typed refusal. An unknown outcome leaves the row `executing`.

If the process crashes before step 1, the approval can still be claimed before expiry. A retry or
bounded reconciler starts by reading the existing outcome. A committed issue is reconciled from
that result even after the class is disabled or the approval expires. If no outcome exists, a
first commit can be attempted only through step 3 under the original claim, before expiry and
with the workspace's live generation. There is no compensating delete.

Check the bound team id, team key and name, label ids and names, and the team's live initial
status key, name and category inside the workspace transaction. A deletion, replacement, rename,
or change to the default status or its category invalidates the effect. Return `target_invalid`
and ask for a new proposal and approval.

## OAuth and revocation binding

Every proposal, approval lookup and execution call verifies the token's subject, client, pinned
workspace and exact consent instance before accessing a row, including when returning a replay.
The caller must still have permission for the action in that workspace. Keep the write class
disabled if the deployed OAuth layer cannot prove the token's consent instance. A reconnect or
refresh can reuse an approval only when the token is proved to carry the same live consent.

Revoking a grant deletes or invalidates that consent and its tokens. In the same control-plane
transaction, every approval for that exact consent in `proposed` or `approved` becomes `revoked`.
Claim and revocation use the same control store and serialize against the same consent. A claim
that wins the race is in flight and is audited as such. Once revocation commits, the old token
cannot claim or replay an approval. A new consent for the same person and client cannot see or
resume it. The internal reconciler can still resolve an existing claim and remains subject to the
workspace commit gate.

A person who leaves the workspace or loses the relevant permission cannot approve or execute.
Check current authorization at proposal, decision and claim, and inside the workspace transaction
before a first commit. A product-session decision must match the pending record's person,
workspace, live grant and the displayed hash. A missing or ambiguous binding fails closed.

## Quotas

Quotas are separate from read quotas and are intentionally low for the first rollout:

| Limit                                                    | Initial value |
| -------------------------------------------------------- | ------------- |
| proposals per client per workspace                       | 20 per hour   |
| proposals per workspace                                  | 100 per day   |
| approved-but-unconsumed effects per person per workspace | 5             |
| executions per client per workspace                      | 20 per day    |
| executions per workspace                                 | 100 per day   |

A quota refusal is typed as `cap_reached` with a retry-after hint and no counter details beyond
what the caller needs. Charge client and workspace totals separately when the proposal or first
claim is committed. A replay does not consume quota again.

## Typed refusals

Every failure is a structured tool error with `code`, human-safe `message` and, where useful,
`retry_after_seconds`. Codes include:

- `validation` — input fails the narrow schema;
- `idempotency_conflict` — the same key names a different payload;
- `not_found` — the approval id is not visible to this caller;
- `expired` — the approval lapsed;
- `consumed` — the approval already produced its effect;
- `payload_changed` — the recomputed hash does not match;
- `revoked` — the exact consent was taken back;
- `cap_reached` — a write quota is full;
- `target_invalid` — a bound team, label or initial status changed and nothing was written;
- `disabled` — the action class is not enabled for this deployment;
- `forbidden` — the person, workspace, client or consent does not match.

Error text never includes access tokens, refresh tokens, session ids, provider secrets or full
approval payloads. Audit rows use hashes and correlation ids instead.

## Audit and correlation

Each transition writes one bounded audit row: event, approval id, workspace, person, client,
action class, payload hash, correlation id, result and time. Payload text is not copied into the
audit row. The workspace object's execution-inbox row carries the same correlation id and the
created issue carries it in internal activity metadata. An incident can therefore answer “which
external approval caused this issue?” end to end without storing secrets or duplicating user
content.

Repeated invalid calls are rate-limited and collapse into one bounded audit row per window, as on
the read path.

## Consent UI

The approval page shows one effect only. For the first class the copy is:

> **Create this issue once?**
>
> - **Client** `<client name>`
> - **Workspace** `<workspace name>`
> - **Team** `<exact team name and key>`
> - **Title** `<exact title>`
> - **Description** `<Markdown preview and exact source>`
> - **Initial status** `<exact status name and category>`
> - **Priority** `<priority>`
> - **Labels** `<exact label names or none>`
> - **Intake** `<yes or no>`
>
> Approving lets this client create exactly this issue once. No rules, notifications, or webhooks
> run for this issue creation. This request expires at `<time>`.
>
> `[Refuse] [Approve once]`

Render the stored payload and its bound display values. Show exact text as escaped text and render
the Markdown preview without loading external resources or executing embedded content. Approve
only from a signed-in product session after checking the exact person, live permission, consent,
workspace and displayed hash on the server. Refusing changes only approval state and its audit row.

## Rollout gate and rollback

External write classes are disabled by default. The first class may be enabled only after
WEB-228's external client compatibility matrix passes on staging, including fresh connect,
reconnect, refresh, revoke and rollback evidence. TRK-187 implements only `track.create_issue`
behind that gate. AGT-235 remains a separate follow-on. An explicit deployment action-class
allowlist controls proposals and claims. An empty or absent list disables both.

Each enrolled workspace stores the class's enable generation with its execution inbox. A missing
or mismatched generation fails closed. Before admitting the first proposal or claim, register the
workspace in the control plane and confirm its generation in the workspace object. This lets the
operator identify every workspace that must apply a disable.

1. Stop enrolling workspaces and admitting proposals and claims for the class in the control
   plane. External propose and execute calls return `disabled`.
2. Set the class to disabled in each enrolled workspace object. This update and the first issue
   commit serialize in the same store. A claim that commits before the local disable may finish.
   After the disable commits, even a previously claimed or queued call cannot first create an
   issue. Report rollback as complete only after every enrolled workspace has acknowledged it.
3. Reconcile results by reading the inbox. An existing outcome can update control-plane state
   and audit without invoking the write path. Once the workspace confirms disablement and no
   outcome, record the old claimed approval as a no-write failure with `disabled`.

Rollback preserves approval and audit rows. Re-enabling creates a new generation. Prior
approvals, including claimed or pending ones, cannot make a first commit in that generation.

## Tests required for implementation

- Canonicalization and hash stability across key order and JSON whitespace.
- Rejection of unknown fields, oversized payloads and control characters.
- Same-grant proposal and execution replays versus idempotency conflicts, with isolation across
  two people sharing the same OAuth client and across an old versus newly issued consent. A
  proposal replay after a target change keeps the original bound effect.
- Product approval requires the bound person's session and rejects missing, tampered or
  cross-workspace approvals, including a mismatch with the displayed hash.
- The rendered team, label and initial-status values match what commits. Replacement, rename,
  default-status change, category change or removal after proposal refuses the effect.
- Execution rejects wrong person, client, workspace, consent, expired, consumed and revoked rows.
- The workspace inbox prevents duplicate issue creation across retries and concurrent calls.
- Issue creation and replay produce no rule, notification, webhook or agent fanout, even with a
  workspace rule configured to create a linked issue.
- A crash after workspace commit but before control-plane consumption reconciles to exactly one
  issue.
- Grant revocation and claim are serialized. Revocation blocks later execution and replay under
  the revoked consent.
- Workspace isolation covers approval records, replay results and committed effects.
- Quotas produce typed refusals without additional writes.
- A rollback racing the first commit allows only effects committed before the workspace disable.
  Reconciliation can read a committed result after disablement. Re-enabling permits first
  commits only from the new generation.

## Explicit non-goals

This design does not create a monolithic all-Gateweave API, expose operator/admin/token/deploy
tools externally, allow free-form mutation payloads, use social publishing as a write class, or
treat OAuth scopes as approval of a specific effect.
