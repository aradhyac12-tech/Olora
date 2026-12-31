# OLOra Bridge: private conversations and activity plans

Added 2026-12-31 / 2027-01-01. Migration `database/migrations/0066_bridge.sql` (rollback: `0066_bridge.down.sql`).

## Parts

| Part | Where |
|---|---|
| Authorization policy | `wcim_chat_basis(a, b)` in 0066 |
| Service | `apps/api/src/bridge/service.ts` |
| Routes | `apps/api/src/bridge/routes.ts` (inside the social route table: same sign-in, gate and CSRF rules) |
| Screens | `web/bridge.js` (inbox and one conversation). Entry points: the Message button on a confirmed connection, the row in Connections, an accepted introduction |
| Notices | the existing outbox and push (`account/events.ts`, `push/service.ts`) |
| Reports, blocks | the existing `/v1/reports` and `/v1/blocks` |

No new main tab, no new service, no paid infrastructure. An open conversation asks the server again every 5 seconds; there is no socket.

## Who may write

`wcim_chat_basis()` is the only place that decides. It is re-checked under the existing pair, user and relationship locks on every write.

| Situation | Open, send, propose, accept, counter |
|---|---|
| Confirmed mutual connection, not revoked or expired | yes |
| Accepted introduction between these two (requester and target) | yes |
| Introduction requested, pending or declined | no |
| The connector of that introduction | no access of any kind |
| Either blocked the other | no |
| Either suspended, or account not active | no |
| `suspend_introductions` restriction on the caller | no new conversations or proposals; existing conversations stay |

The client never names the other person. A conversation is opened from a connection id or an introduction id that the server ties to the caller. Anyone outside the pair gets `NOT_FOUND`.

An accepted introduction is remembered on the conversation when it is opened, because retention later removes the request row. **An introduction accepted but never opened before its request row is removed gives no conversation.**

## History after a block or a removed connection

- The history stays readable for both. The composer is closed. The other person's username and picture are no longer shown.
- Pending plans and accepted plans still ahead are cancelled (database trigger).
- Unblocking does not reopen. Only something newer than the separation does: a new confirmed connection or a new accepted introduction.
- Nothing is deleted by a block or a removal. A person can still report a message.

## Activity plans

Kinds: coffee, study together, walk, quick online call, professional discussion, custom. Optional public place (120) and note (300).

```
pending  --awaited person: accept-->  accepted
pending  --awaited person: decline--> declined
pending  --awaited person: counter--> pending (revision + 1, the other person awaited)
pending  --maker of the offer: cancel--> cancelled
accepted --either, before the start: cancel--> cancelled
pending  --14 days or the start time passes--> expired
```

- Every answer names the `revision` it answers; an answer to an older offer is refused.
- The same answer sent twice succeeds once. A new proposal carries a `clientId`; a retry returns the first one.
- Start time: more than 5 minutes and less than 120 days ahead. Stored as an instant plus the proposer's time zone.
- At most 3 pending per conversation, 20 a day per person, 20 rounds per plan.
- "Did you meet?" is asked of each person after the start. A meeting counts only when both say yes. Location is never used. Nothing is added to a calendar.

## Limits and abuse

| Rule | Value |
|---|---|
| Messages per person | 30 a minute |
| Before the other person has replied | 5 |
| Same text (over 20 characters) | 5 conversations an hour |
| New conversations | 40 a day |
| Message length | 2000 |
| Route budgets | 120 reads, 60 writes a minute |

Refusals for flooding are written to the trust audit (ids and codes only). One `clientId` stores one message.

## Privacy

| Question | Policy |
|---|---|
| Retention | Messages and plans are kept while both accounts exist |
| Delete for me | Hides everything so far from the caller only. The hourly job deletes messages that both have cleared |
| Account deletion | The person's conversations, messages and plans are removed for both |
| Reports | Only the message the reporter attaches is copied to the report (up to 20 per open report). The copy survives "delete for me". It goes when the report goes: 365 days after closing, or with either account (the existing report rule) |
| Moderators | See the attached copies only. No route reads a conversation. Opening a report is audited |
| Export | Conversations (other person's name), messages you sent, your plans. Not the other person's messages |
| Notices | Fixed sentences with no name, text, time or place. In the app and push only, no email. Muting stops them |
| Logs, audit, metrics | Never message text |
| Device | Nothing about conversations is stored in the browser or app |

## Measurement

Admin > Pilot analytics, totals only, small numbers hidden: conversations started, from an introduction, first message, replied, plans suggested, accepted, declined, moved, cancelled, repeated, confirmed by both, message reports, blocks, median hours to a reply. No time-in-app figures.

## Not built

Groups, attachments, voice, typing or online indicators, read receipts shown to the other person, message editing or unsending, paging of the inbox beyond 100 conversations, a live socket, email notices, automatic abuse detection on message text.
