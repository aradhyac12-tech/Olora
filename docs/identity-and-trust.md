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
