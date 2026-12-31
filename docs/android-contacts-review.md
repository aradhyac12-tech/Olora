# Android contact access — review (Phase 2G)

**Status: NOT TESTED on a device. NOT VERIFIED against current official documentation** (this session had no network, so Android and Google Play documentation could not be read). Everything below that is not a statement about this repository is from general knowledge and must be re-checked before any decision.

## What the repository does today (read from source)
- `plugins/contacts/android/src/main/AndroidManifest.xml` declares `android.permission.READ_CONTACTS`; `targetSdkVersion` 36 in the plugin's `build.gradle`.
- The web layer (`web/network.js`) asks for the permission **only after** the person taps a scan button (changed in Phase 2G; before, the launch screen asked and also switched on inbound discovery).
- Fields read: emails and phone numbers (projection `{ emails: true, phones: true }`). Raw values never leave the device; sha256 of normalised values is sent (`docs/contact-matching-security.md`).

## Options to compare
| | Broad permission (today) | System picker (`ACTION_PICK` on the Email / Phone data URIs) | Newer platform contact picker (reported for recent Android versions) |
|---|---|---|---|
| Permission | `READ_CONTACTS` runtime permission | none; the system grants read access to the single selected row | **unverified**: believed to be field-scoped and multi-select |
| Multi-select | n/a (all contacts) | single contact per launch (unverified for current versions) | **unverified** |
| "Scan my address book" workflow | works | does **not** support it: the person must pick one contact at a time | **unverified** |
| Privacy | highest exposure | lowest | lower than broad permission |
| Play policy | sensitive permission; needs a declared core-functionality justification and a permissions declaration (**verify current rules**) | no declaration | **verify** |

## Recommendation (pending verification)
1. Keep the broad permission for now: the product feature is a whole-address-book scan, which the single-pick intent cannot do.
2. Add the picker as a **second, lower-access path** ("Choose contacts to check") once it is confirmed on a real device and in current documentation; it also fits users who refuse the broad permission.
3. Do not replace the existing implementation until multi-select, email and phone availability, minimum Android version and Play policy are confirmed.

## Device test plan (none executed)
Granted / denied / revoked-in-settings-while-running / empty address book / large address book (thousands) / several emails and numbers per contact / national and international formats / app restart mid-scan (expected today: the scan restarts, because resume state is in JavaScript memory only). Record device model, Android version, target SDK.
