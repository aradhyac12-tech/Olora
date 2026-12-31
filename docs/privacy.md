# Privacy model (Slice 4)

- **Private by default.** New accounts: `discoverable=false`, `accepts_introductions=false`. Nothing about them is searchable or linkable until they choose.
- **Two separate consents.** "Let people find me" (discoverable) and "Let people ask me for introductions" (accepts_introductions) are independent. A route needs the target discoverable *and* the connector accepting introductions. Each change updates the `users` flag and the `consents` row in one transaction and writes an audit event.
- **Per-connection permission.** Either participant can pause introductions through one connection (`allows_traversal=false`) without ending it.
- **Mutual, revocable relationships.** A relationship is trusted only when both participants confirmed independently (see Trusted rule). Either side can end it at any time; ending is terminal.
- **Blocks are silent.** The blocked person is never told. Their view of an ended connection looks like any other ended connection (`ended_reason` is internal, never serialised), their links to the blocker read "unavailable", and blocks do not appear in any list they can read. Blocks end live relationships and remove both people from each other's routes immediately (DB trigger + engine + SQL filter).
- **No identifiers leak.** Other users' ids and emails never appear in relationship/block responses. Username lookup reveals only display name, avatar, username and an optional aggregate count of confirmed Olora connections when the owner explicitly opts in.
- **Names are self-asserted.** The UI says "Name from their own profile · not verified".
- **External handles** are self-declared, visible only to their owner, never used for discovery or trust, and never scraped.
- **Data rights.** `GET /account/export` returns everything stored about the caller (others only by display name); `POST /account/delete` hard-deletes the account and cascaded rows.

## Trusted-relationship rule (all 8, enforced in code and DB)
1. distinct participants; 2. eligible type (acquaintance, colleague, classmate, family, community_member); 3. both confirmations `confirmed` independently; 4. both confirmations not revoked; 5. permission granted (both `allows_traversal`); 6. not expired; 7. not revoked; 8. no block in either direction.
Backend: `PgGraphStore` EDGES_SQL + engine. Database: `wcim_trusted_relationships` view, `wcim_relationship_lifecycle_guard`, `wcim_confirmation_guard`, block triggers.

- **Community trust count** is opt-in, aggregate-only and computed from the trusted relationship view. It is not an identity check or a guarantee of safety.

## Slice 5.3 additions
- Every new visibility setting defaults to **off**: name search and showing contact verification, identity check, mutual connections and account age. Each affiliation and community membership has its own visibility switch. "Allow off-network requests" is the exception: it is on by default, but has no effect unless the person has also chosen to accept introductions.
- Off-network requests are visible to the requester and chosen connector only. See `data-retention.md` for what is stored about the named non-member and when it is erased.
- A reported person never learns who reported them. Moderation notes are visible to moderators only.
- Analytics are aggregates with small-number suppression. Community admins receive no browsing or search history.
- Export and deletion cover the new data; reviewer identities, internal notes, evidence pointers and other people's ids are excluded from export.

## On the device
- `localStorage` key `olora.cache` holds one person's profile, connections, introductions and notifications so a launch can show them before the server answers. Nothing else is written there (no block list, staff data or search results). It is removed on sign-out, on an expired or refused sign-in, for another account, and after 7 days. Data an action has just changed is dropped until it has been loaded again.
- The service worker (`web/sw.js`) keeps only this site's own static files. It does not handle API requests.

## Profile photos
- Optional, chosen from the device. The person positions it in a circle; the browser crops and re-encodes that square; the server strips remaining metadata and stores it in the database.
- Served from a random address that needs no sign-in. Removed with the account, and included in the data export.
