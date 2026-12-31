# Olora identity and trust model

Olora shows four separate kinds of evidence. There is no combined score, rank or "verified person" badge, and each is shown to others only with the owner's permission.

| Dimension | What it means | What it does not mean |
|---|---|---|
| **Contact verified** | The person controlled the account's email address (one-time code, or an email Google had verified). | Who they are. Phone verification is not implemented. |
| **Person identity checked** | A reviewer (or a future provider) completed all listed checks on a stated date. | A government guarantee, or anything about character. Expires after 24 months; a display-name change ends it. |
| **Affiliation verified** | An institution link confirmed by a stated method. Institutional email yields only "member". | Current enrolment or employment from email alone. Valid 12 months, then re-check. |
| **Community confirmed** | At least one mutually confirmed connection with an established counterpart (verified email, account 14+ days). | Identity proof. It is a yes/no signal, not a count or popularity measure. |

The pre-existing opt-in aggregate connection count (`show_trust_count`) is unchanged. External profile handles remain self-declared and private. Owning a social account is never treated as identity; no social platform is used for verification.

## Identity checks

No provider is configured. `IdentityProvider` is an interface only. With `IDENTITY_MANUAL_REVIEW=false` (default) the app says checks are unavailable.

Before enabling manual review, write down and train reviewers on:

1. Who may review (`identity_reviewer` role) and how their own conflicts are handled. The software blocks self-review.
2. A live video or in-person check of a document: view it, do not record, copy, photograph or upload it.
3. The three required confirmations: document viewed live, person matches document, name matches profile. An uploaded photo of an ID is never sufficient, and there is no upload feature.
4. Recording only a pointer (such as a ticket number) as the evidence reference.
5. Rejection reasons, the 7-day wait before re-applying, appeals (decided by a different person) and revocation.
6. The legal basis and notices required where you operate.

Identity checks are optional. Nothing in the product requires one; making it mandatory would need a documented risk justification first.

## Affiliations

Only a staff admin creates institutions, registers email domains and appoints institution admins. Methods: institutional email, single-use institution invitation, confirmation by that institution's admin, or manual review. Users cannot create institutions.

## Limits of the evidence

Several accounts controlled by one person can confirm each other. The age and verified-email conditions raise the cost; they do not prevent it. Treat the community signal as context, not proof.

## How the signals appear in the interface (Profile → Verification)
Three tabs: Verification (email, optional identity check, organisation affiliations, people who confirmed me), Education, and Help (reports, restrictions, appeals, history). Each evidence type is its own card; nothing is combined into a score.

| Signal | Source | Date shown | Expiry | Others see it when | Does not prove |
|---|---|---|---|---|---|
| Email | one-time code or sign-in provider | confirmation date | none recorded | the owner turns on "Show that my email is confirmed" (name and picture level, also to strangers) | who the person is |
| Identity check | a reviewer sees a document live | check date | 24 months, ends on a name change | the owner turns on "Show my identity check" | anything about connections or affiliations |
| Affiliation | institution email, invite code, administrator or manual review | verification date (`verified_at`) | `expires_at`; an expired, revoked or suspended-institution affiliation is never shown | the owner keeps "Show on my profile" on **and** the viewer is connected to the owner (a stranger never sees it) | current employment or study |
| Community signal | computed each time from current mutually confirmed connections, at least one with a confirmed email and an account older than the configured number of days | **not recorded**: the card says so | none of its own; it disappears when the connections behind it end | the owner turns on "Let others see that I have mutually confirmed connections" **and** the signal is present | identity; it cannot rule out one person controlling several accounts |

Tested: `apps/api/tests/pg/trust.evidence.integration.test.ts` (privacy switch, hidden, expired, revoked, suspended institution, stranger, cross-user).
The account-wide introduction permission (Privacy → How my connections can involve me) and the per-connection permission stay separate; both must allow a request.
