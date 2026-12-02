# External writes: effect-bound approvals

Track's external MCP facade is read-only. This document is the design gate for the first write.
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

The MCP server may validate input shape, but it must not trust the client's explanation of what
the person saw. The product UI is the only approval surface. It renders the normalized effect
that the server will execute, not the client's prose and not a scope string.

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
| `priority`    | Optional; one of Track's existing priority names, defaulting to the team default           |
| `labels`      | Optional; at most 10 existing label names, duplicates removed in first-seen order          |
| `intake`      | Optional boolean, materialized as `false` when omitted                                     |

The first slice deliberately has no parent, assignee, project, dates, estimates, custom workflow
state, file upload, comment, edit, delete, merge or status transition. Those are separate action
classes with separate approvals and risk analysis.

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

Both keys are client-supplied idempotency keys: ASCII, 8-128 characters, unique per OAuth client,
workspace and action class. A replay with the same key and same normalized payload returns the
first outcome. A replay with the same key and a different payload is `idempotency_conflict`; it
never creates a second effect.

## Normalization and hashing

Normalization happens before the person consents and the normalized payload is what executes.
It must be deterministic and independent of JSON serialization order.

1. Validate with a strict schema. Unknown fields are rejected.
2. Materialize every default into the payload.
3. Validate enum values and bounded lengths.
4. Preserve user text exactly. Do not trim, collapse, rewrite or “improve” it; the approved text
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

The hash does not replace the separate approval columns for person, client, consent, expiry and
state. Those columns are part of the binding even though they are not inside the payload hash.

## Approval record

The control-plane table is logically:

| Column                                      | Meaning                                                                                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                        | Random approval id, shown to the person and client                                                                                     |
| `workspace_id`                              | Exact workspace the effect may touch                                                                                                   |
| `person_user_id`                            | Person who must approve, normally the token subject                                                                                    |
| `oauth_client_id`                           | Public OAuth client id; never a secret                                                                                                 |
| `oauth_consent_id`                          | Exact consent instance under which the token was issued; stored as a value, not a foreign key, because revocation deletes consent rows |
| `action_class`                              | Narrow class such as `track.create_issue`                                                                                              |
| `payload_json`                              | Canonical normalized payload, bounded at 64 KiB                                                                                        |
| `payload_hash`                              | 64 lowercase hex characters                                                                                                            |
| `proposal_key`                              | Client proposal idempotency key                                                                                                        |
| `execution_key`                             | First client execution idempotency key, once supplied                                                                                  |
| `correlation_id`                            | Random id shared by proposal, consent, execution, audit and downstream write                                                           |
| `state`                                     | `proposed`, `approved`, `refused`, `expired`, `revoked`, `executing`, `consumed` or `failed`                                           |
| `expires_at`                                | Fifteen minutes after creation for the first class                                                                                     |
| `decided_at`, `executing_at`, `consumed_at` | State timestamps                                                                                                                       |
| `failure_code`                              | Typed terminal failure, when present                                                                                                   |
| `execution_ref`                             | Created object's stable reference, for example the issue key, without secrets                                                          |
| `created_at`, `updated_at`                  | Audit timestamps                                                                                                                       |

Indexes cover pending approvals by person, execution by id, replay lookup by client/workspace/
action/proposal key, and revocation lookup by exact consent. Approval payload listings are
workspace-scoped and redact nothing from the effect itself: the person must see exactly what will
happen. The schema has no credential fields, and the server must never add provider tokens or
session material to a normalized payload.

## State machine

```text
proposed --approve--> approved --claim--> executing --success--> consumed
   |                    |             \--terminal failure--> failed
   |                    |
   |--refuse--> refused |--expiry--> expired
   |--expiry--> expired
   |--grant revoked--> revoked
```

- `proposed`: created and waiting for the person.
- `approved`: the person approved the exact hash before expiry.
- `refused`: terminal; the person refused.
- `expired`: terminal; approval or execution did not begin in time.
- `revoked`: terminal; the exact OAuth consent was taken back before execution began.
- `executing`: one execution attempt owns the approval. It is reconciliation state, not proof
  that the downstream write happened.
- `consumed`: terminal; the workspace object recorded exactly one successful effect.
- `failed`: terminal; the workspace object proved it made no write and returned a typed terminal
  failure, such as a label that no longer exists.

An approval is consumable only when it is `approved`, unexpired, belongs to the calling token's
person, client, workspace and exact consent, and its recomputed payload hash equals the stored
hash. Any mismatch is a typed refusal.

## Exactly-once across D1 and a workspace object

The control plane and workspace object are different strongly consistent stores, so one database
transaction cannot span approval consumption and issue creation. The design therefore makes the
workspace object's inbox the authority for write uniqueness and uses a replayable two-step commit.

1. The control plane atomically changes `approved` to `executing` after checking workspace,
   person, client, exact consent, action class, hash, expiry and quotas. The first execution key
   is written in the same conditional update.
2. The facade calls the workspace object with `approval_id`, `correlation_id`, the normalized
   payload and its hash.
3. Inside one workspace-object SQLite transaction, the object:
   - inserts an execution-inbox row keyed by `approval_id`;
   - verifies the hash and current target references;
   - creates the issue and its activity rows; and
   - records the created issue key on the inbox row.
     A repeated `approval_id` returns the first stored outcome and performs no second write.
4. The control plane marks the approval `consumed` with the returned execution reference.

If the process crashes before step 1, nothing happened and the approval can still be executed
before expiry. If it crashes between steps 1 and 3, a retry safely re-drives the same call. If it
crashes between the workspace commit and the control-plane update, the retry first receives the
inbox replay and then marks the approval consumed. The write is exactly once because the inbox key
is the approval id, inside the same object that owns the write.

If the object proves no write happened and returns terminal failure, the control plane marks the
approval `failed`. If the outcome is uncertain, the approval stays `executing` and a bounded
reconciler retries the idempotent workspace call. There is no compensating delete.

The execution target may change between proposal and execution. Validation happens again in the
workspace transaction. For the first class, a missing team or label is terminal before any write;
it never substitutes another target.

## OAuth and revocation binding

The token verifier used by the write facade must identify the exact consent instance under which
the access token was issued. If the deployed OAuth layer cannot prove that link, external writes
remain disabled; falling back to “the client still has some consent” is not acceptable.

Revoking a grant deletes or invalidates that consent and its tokens. In the same control-plane
transaction, every approval for that exact consent in `proposed` or `approved` becomes `revoked`.
An approval already in `executing` is not presented as cancelled retroactively; it is an in-flight
effect whose result is reconciled and audited. New execution attempts check revocation before
claiming.

A person who leaves or loses membership in the workspace can no longer approve or execute. The
approval checks membership again at decision and execution time.

## Quotas

Quotas are separate from read quotas and are intentionally low for the first rollout:

| Limit                                                    | Initial value |
| -------------------------------------------------------- | ------------- |
| proposals per client per workspace                       | 20 per hour   |
| proposals per workspace                                  | 100 per day   |
| approved-but-unconsumed effects per person per workspace | 5             |
| executions per client per workspace                      | 20 per day    |

A quota refusal is typed as `cap_reached` with a retry-after hint and no counter details beyond
what the caller needs. Quota rows are keyed by workspace, client and action class so one product
feature cannot starve all others.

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
- `target_invalid` — the team or label no longer exists and nothing was written;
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
> Client: `<client name>`  
> Workspace: `<workspace name>`  
> Team: `<team>`  
> Title: `<exact title>`  
> Description: `<exact Markdown preview>`  
> Priority: `<priority>`  
> Labels: `<labels or none>`  
> Intake: `<yes or no>`  
>
> Approving lets this client create exactly this issue once. It does not allow the client to
> write anything else. This request expires at `<time>`.
>
> `[Refuse] [Approve once]`

The rendered preview is generated from the normalized payload stored in the approval row. The
approve control is disabled until the workspace, membership, exact consent and hash are loaded
and mutually consistent. Refusing is side-effect-free apart from the approval's own terminal
state and audit row.

## Rollout gate and rollback

External write classes are disabled by default. The first class may be enabled only after the
external client compatibility matrix passes on staging, including fresh connect, reconnect,
refresh, revoke and rollback evidence. The deployment gate is an explicit action-class list such
as `EXTERNAL_WRITE_CLASSES=track.create_issue`; an empty or absent list disables every write.

Rollback is immediate and non-destructive: remove the class from the enabled list. Proposal and
execution then return `disabled`; no pending approval is deleted, and the audit trail remains.
Re-enabling does not revive expired, refused, revoked, consumed or failed approvals.

## Tests required for implementation

- canonicalization and hash stability across key order and JSON whitespace;
- rejection of unknown fields, oversized payloads and control characters;
- proposal replay versus idempotency conflict;
- consent cannot approve a missing, tampered or cross-workspace approval;
- execution rejects wrong person, client, workspace, consent, expired, consumed and revoked rows;
- the workspace inbox prevents duplicate issue creation across retries and concurrent calls;
- a crash after workspace commit but before control-plane consumption reconciles to exactly one
  issue;
- grant revocation revokes pending approvals and blocks later execution;
- workspace isolation: no row or execution leaks across workspaces;
- quotas produce typed refusals without additional writes;
- rollback disables proposal and execution while preserving audit rows.

## Explicit non-goals

This design does not create a monolithic all-Gateweave API, expose operator/admin/token/deploy
tools externally, allow free-form mutation payloads, use social publishing as a write class, or
treat OAuth scopes as approval of a specific effect.
