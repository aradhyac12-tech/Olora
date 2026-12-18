# Manual identity review ($0, no provider)

`IDENTITY_MANUAL_REVIEW=true` (now the default in `render.yaml`) turns on the review queue that already existed. Nothing is verified automatically.

**Setup:** an admin grants the staff role `identity_reviewer` to people you trust (Admin > Members). A member requests a check in Profile > Verification; a reviewer claims it, meets the person live (video or in person), and records the result under Staff > Identity checks.

**A reviewer must confirm five separate things** before approving: document seen live, person matches the document, legal name matches the profile, date of birth matches, person is at least 18. The reviewer types the date of birth from the document; the server computes age (`ageOn`) and refuses under 18. **The date of birth is not stored**, and neither are images or the document number. A reviewer cannot approve their own check; the assigned reviewer decides; every step is audited; approvals expire.

**What this is not:** it is a person's judgement, not proof the document is genuine. It is shown as "identity manually reviewed", never as cryptographic verification. OCR, MRZ and NFC chip checks are NOT built (see below).

**Not built from this brief (honest list):** Tesseract/OpenCV document analysis, MRZ parsing with check digits, QR/barcode extraction, and NFC passport-chip validation against issuing-state certificates. Each needs real work and test documents; none is claimed. The Didit provider code from earlier remains optional and off unless configured.
