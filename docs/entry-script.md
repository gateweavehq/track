# What the first script carries

Every page, the sign-in page included, starts with the same entry script. This note records what is
in it and what could move behind the signed-in layout, so the next change starts from numbers.

Measured on 2027-01-01 (Track 0.67.6): `bunx vite build --sourcemap` in `apps/web`, then the bytes of
the entry script attributed to each source through its source map (97 % of the file is mapped). The
entry is 605 KB raw, 194 KB gzip. For comparison, Gateweave Mail 0.13.18 built the same way: 494 KB
raw, 158 KB gzip.

| part of the entry                                                                                       | KB raw | only for a signed-in person? | can it move behind the signed-in layout?                                                                           |
| ------------------------------------------------------------------------------------------------------- | ------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| react-dom, react, scheduler                                                                             | 218    | no                           | no                                                                                                                 |
| TanStack router, start client, history, store                                                           | 91     | no                           | no                                                                                                                 |
| better-auth and its fetch client                                                                        | 39     | no, sign-in itself           | no                                                                                                                 |
| seroval (server data)                                                                                   | 36     | no                           | no                                                                                                                 |
| sonner (toasts, in the root)                                                                            | 34     | no, sign-in shows toasts     | no                                                                                                                 |
| tailwind-merge                                                                                          | 30     | no                           | no                                                                                                                 |
| sync client (optimistic, client, idb, store, transport)                                                 | 35     | yes                          | yes: `routes/$workspace.tsx` imports it at the top for its loader, and `lib/replica.ts` imports its delete helpers |
| protocol mutation and source schemas, part of valibot                                                   | ~20    | yes                          | mostly, together with the sync client                                                                              |
| idb, fractional-indexing                                                                                | 7      | yes                          | yes, together with the sync client                                                                                 |
| upload outbox, drafts, push device                                                                      | 7      | yes                          | partly: reached through the sign-out cleanup in `lib/replica.ts`                                                   |
| protocol domain helpers (cycles, statuses, display, repeat, limits)                                     | 7      | yes                          | no: the workspace routes' `validateSearch` and route options read them when the router starts                      |
| workspace helpers in `src/lib` (filters, views, issues, cycles, statuses, dates, inbox, insights, runs) | ~26    | yes                          | no: same reason                                                                                                    |
| route tree, root, shared components, icons                                                              | 15     | no                           | no                                                                                                                 |

What Track carries and Mail does not is about 111 KB raw: the sync client, the protocol's schemas and
the workspace routes' search helpers. Of that, about 50-60 KB (8-10 % of the entry) can move behind
one border without changing how a route reads its address: an `await import` of the sync client in
the `$workspace` loader, and the replica delete helpers imported on demand.

More than that needs the workspace routes to stop importing their filter, view and cycle helpers at
module level, for example by keeping search parameters as plain strings in the route and validating
them inside the lazily loaded page. That changes how every workspace route reads its address.
