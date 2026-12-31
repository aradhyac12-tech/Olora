# Introduction Constellation

Replaces the Living Tree. It is the first thing on the **Introduction** page; requests (the inbox) stay directly under it. File: `web/constellation.js`.

## What is drawn
- You in the middle, people you know around you (closer when the tie is closer), people they can introduce you to further out, in the direction of whoever can introduce you.
- Every person and every line between two people is a stored relationship from `GET /v1/network/tree` (same eligibility, privacy and block rules as search).
- A longer path is an unnamed thread that fades out. The server names nobody on it.
- Brighter line = better chance (the server's existing estimate, `strength/model.ts`).
- Texture only, never a person: the points inside a knot, and the blurred web behind (left out when there is no network).

## Data (additive, no migration)
`destinations[]` of `GET /v1/network/tree` gained:
- `routes[]`: every way to the person through someone shown, best chance first, each `{ introducerId, chance: { band } }`.
- `latest`: the viewer's own newest request to them, `{ id, state, introducerId }`; open, or closed in the last 30 days. Cancelled = `null`.
- `more` is now true only when someone really is left out.
The page still works against an older server: other routes are then shown without an estimate.

## Requests
`POST /v1/introductions` and the existing `requester_cancel` transition. One tap, no reason asked: the required message is filled in as "I would like to meet NAME. Could you introduce us?".
Nothing is shown as sent before the server confirms. A failed send is retried with the same idempotency key. The light travels only as far as the request has: to the introducer, then on to the person once the introducer agrees.

## Rendering
Plain canvas, own projection (no WebGL, no library). Draws only while something changes and only while on screen. Fewer threads and a smaller surface on a phone that cannot keep up. With "reduce motion" the camera goes straight there. Without a canvas, and from the list button, the same people and actions are a plain list.
At most 8 introducers and 4 people each at first; "Show more people" goes to 12 and 6; "Show all" opens one introducer.

# The thread
`web/thread.js`: a dense folding ribbon of ordered lines with loose fibres around it, on Home and on every signed-out screen. On Home it still rests when nothing is waiting. The dots are real confirmed connections.
