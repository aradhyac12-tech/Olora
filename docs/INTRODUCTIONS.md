# Introductions

**Two rings turn until someone you know lines up between you and the person you want to meet.** A straight line is an introduction that can happen. Files: `web/introductions.js` (find and ask), `introductionsTab` in `web/app.js` (questions waiting for you, earlier requests), `apps/api/src/introductions/people.ts` (who, why, through whom).

## The page, top to bottom
1. Questions waiting for your answer, if any: who wants to meet whom, their note, and yes / Decline / Ignore.
2. One surface: a search field, the rings, a name, why this person, who knows you both, an optional note, one button.
3. Requests: one line each, opened for details. Only if there are any.

## The rings
You are in the centre, people who can introduce you on the inner ring, people you could meet on the outer one. The most relevant person starts in front, at the bottom, next to their name; both directions lead to the next most relevant. Swipe sideways to turn, tap anyone to bring them forward, tap another person in the middle to go through them. Up and down still scrolls the page.
Hundreds of people become fine marks, never a pile (`ring()`, tested from 1 to 400 people). Lines are only what the server returned. The accent colour appears only for the part of the way a request has really gone. Plain 2D canvas: no WebGL needed. Without a canvas the list is shown with the same people and action.

## `POST /v1/introductions/people`
Body `{}` for suggestions (at most 60) or `{ q }` to search by name, username, university, community, interest or skill. POST, so what someone types is never in an address or a log.
- Shown: name, picture, username, up to two things in common that the other person chose to show, and the people the viewer already knows who can introduce them.
- Never shown: headline and the rest of a locked profile, anyone further away, counts of mutual connections.
- Order: things in common (60%), then the existing estimate of how likely it is (40%), then people already asked go last. Not popularity.
- Being shown is not permission: `introductions/service.ts` checks the whole way again when a request is sent and at each yes, inside the transaction.

## Rules worth knowing
- No note written: the message is the fixed sentence "Could you introduce us?" and is not displayed as anyone's words.
- After a block, the request leaves the screen and count of whoever was being asked. The asker still sees it as unanswered: a change would reveal the block.
- A no is shown to the asker as "Didn't go ahead", without a name. (That someone said yes first is shown, so a later no can be inferred.)
- Ignore hides a question on that device. Nothing is decided, nobody is told, it closes by itself after 7 days.
- `GET /v1/network/tree` stays for installed apps that still use it, with the same corrections.

## The thread
`web/thread.js`: a dense folding ribbon with loose fibres, on Home and every signed-out screen.
