# Photo, age and identity checks

## What was there before, and what was missing
| Part | Before | State now |
|---|---|---|
| Account | Email codes, SMS or Telegram for the number (`contact_verifications`, `user_contacts`) | unchanged, reused |
| Identity | `identity_checks` with a state machine; a reviewer meets the person live; optional paid provider (Didit, off) | same table; new method `document_photo_review` |
| Live person, photo | nothing. A stolen photo was only found by a report | `trust_checks` (`live`, `photo`) |
| Age | a tick box ("I am 18") | `trust_checks` (`age`), decided by a reviewer |
| Evidence | university upload was removed; its encryption (`trust/sealed.ts`) was still there | reused, `case_files` |

**Weak spots found:** age rested on a statement alone; nothing tied a profile photo to a person; one document could be reviewed for two accounts; a member under 18 could not be kept out by evidence. All four are addressed here.

## States
`not_started → pending → processing → under_review → verified`, with `needs_action`, `rejected`, `expired`, `revoked`. The database refuses "verified" from anywhere but `processing` or `under_review`, refuses it for age without a document review, and refuses moving a verified photo check to another photo. `verification_events` is append-only and records every change with actor and reason.

| | Who may confirm | What it means | What it does not mean |
|---|---|---|---|
| Account | code | controls the email or number | who they are |
| Live person confirmed | software, or a reviewer when asked | a person followed the movements in front of a camera | who it is, name, age |
| Profile photo matched | software, or a reviewer when asked | that live person looks like this exact profile photo | name, age, honesty, or that the photo is unedited |
| Age checked | software when nothing is in doubt (see “Without a reviewer”), otherwise a reviewer | a document showing 18+ and a matching live face | that the document is genuine |
| Identity checked | software when nothing is in doubt, otherwise a reviewer | as above, and the name matches the profile name | that the document is genuine, or that the person is trustworthy |

There is no combined badge. Doubt never becomes "verified", and software never rejects anybody.

## Without a reviewer (added 2026-12-28, at the owner's request)
`AUTO_VERIFY`: `on` (default), `chip` (only a genuine chip) or `off` (always a reviewer, as before). The rule is one function, `automatic` in `trust/checks/decide.ts`; every reason it gives is shown to the reviewer.

| Way | Everything below must hold |
|---|---|
| Both | live movements followed with an ordinary camera; 18 or older; the profile name is on the document (at least a given and a family name; middle names may be missing); the document is on no other account; no open warning; nothing refused or taken back before; no appeal; the member agreed to `checks-v2` |
| Chip | the country's signature is valid, the chip is the same document as the page, not expired, not shown to be a copy, and its photo is the live person |
| Pictures | taken with Olora's camera screen; not expired; chosen country and kind; the printed photo is the live person; not a black-and-white copy; and one of the three readings below |

| Reading | Documents | What has to agree |
|---|---|---|
| Lines | passports, travel documents, most cards and permits | every check digit; the birth date a second time on the page and one more value |
| Barcode | licences of the United States and Canada | the barcode on the back and the text on the front: birth date and one more value |
| Page (`page.ts`) | licences of the EU model and of India, cards with English labels | the page is read twice in two ways: surname, first name, birth date, end date and number must be the same both times, and the page must name the chosen country and the kind of document |

The page reading is the weakest: nothing on such a page can check itself, so it shows only that the text was read correctly. If the first picture gives nothing certain, a licence is asked for once more (`page_unreadable`); after that a person looks. Pages in other alphabets, or without labels in a known form, always go to a person. The member sees which parts were read (name fits, birth date, still valid, face), never the values. The text itself is used in memory and not kept.
**Tested with made-up specimens only.** How often real licences go through by themselves is not known.

**What the picture way cannot do:** recognise a good forgery. Check digits can be computed by anyone, and a printed or edited document that is consistent, with the photo of the person in front of the camera, will pass. Whoever needs more sets `AUTO_VERIFY=chip`. Never call the result "genuine document".
Software never refuses. An automatic result has no reviewer in the history, is marked “automatic” under Admin > Verification > Confirmed lately, and can be taken back there. Tested with a specimen and a chip made by OpenSSL; **not measured on real passports**, so it is not known how many go through by themselves.

## Live pictures
Five pictures: front, three movements (left, right, closer; 12 possible orders from a secure random source), front. The next movement is told only after the last picture arrived; 40 seconds each, 4 minutes in all, each answered once (row lock), one open session per account. The SHA-256 of every picture is kept for 30 days, so the same file is refused everywhere.

The turn is measured by the nose leaving the middle between the eyes. A photograph held and turned keeps its nose in the middle.

**What it stops (tested with real pictures and the real models):** a printed photograph, one still sent five times, a different person, a second person taking over, movements in the wrong order, darkness, several faces, no face.
**What it does not stop, honestly:** a live deepfake, a very good mask, a program that feeds pictures into the browser in place of the camera and reacts to the instructions, a willing look-alike or twin. Known camera programs are recognised by name only, and those cases go to a person. This is not certified presentation-attack detection.

### The guide on the phone
`web/face.js` (a worker, about 60 lines) runs the same YuNet detector as the server on the same half-size copy that the server makes, so both measure the same,, with `web/face-net.bin` (106 KB, written by `apps/api/models/to-web.py`). It says one thing at a time (no face, dark, off the middle, a little more, too far, hold still) and takes the picture when it is right three times in a row. Its limits are stricter than the server's. It decides nothing and sends nothing: the server looks again. A picture the phone finds doubtful is taken after 18 seconds anyway, or with "Take it now". After 32 seconds without any face it stops and says why. On a phone where it cannot run, the old countdown is used.

Reasons name the movement: `no_face` (looking straight), `turned_too_far`, `too_close`, `picture_black`. The server log line `checks.live.not_confirmed` holds the reason and, for each movement, the number of faces, the brightness, the turn and the nearness against the first picture, with no member. `checks.document.unclear` says why a document photo was asked for again.

## Live person and profile photo are two results
One session gives both. No profile photo, or one that cannot be compared: "Live person confirmed" is still possible, "Profile photo matched" is not, and the member may keep the photo. Nothing is noted against an account without a photo, and a live picture never becomes a public one. A new photo ends the match and leaves the live result; no document is needed again. *Any* new picture ends the match, even a small edit: telling a harmless edit from a swapped face reliably is not possible here. A later attempt that fails never takes a confirmed result away.

| Situation | What happens |
|---|---|
| Clear glasses | nothing special; the comparison runs |
| Reflections | if the faces match, fine; if not, the message says so, taking glasses off is only a suggestion, and a person can be asked |
| Dark glasses, mask | never confirmed by software; a person can be asked straight away |
| Face covered, cut off, from the side (nose more than 0.3 eye distances off the middle), tiny, dark, blurred or heavily smoothed on the profile photo | "cannot compare", not "does not match" |
| Friends on the photo | fine while the main face is about three times larger (by area) than any other |
| Colour, light and black-and-white filters, mild smoothing | compared normally |
| Cannot turn the head | "Move the phone instead of my head": the camera sees the same change. Or a person is asked, after the first try, with a note |

**Not detected, said openly:** an AI-made or face-swapped profile photo that still looks like the live person will match, because the comparison only asks whether the faces look alike. A hand over the face is noticed only if it lowers the likeness. Reshaping filters are noticed only the same way.

Glasses and masks are found by comparing small areas of one face with its own cheeks, so skin tone cancels out. Measured on 28 real faces with drawn accessories: contrast at the eyes, relative to the cheek, was 0.17 or more without and 0.02 or less with dark glasses (limit 0.06); contrast at the mouth 0.19 or more without and 0.07 or less with a mask (limit 0.085). Dark glasses lowered the likeness only to 0.76 on average, so the likeness alone would have let them pass. **Real glasses, real masks, beards, scars, facial differences and a range of skin tones still have to be tried with real people.**

## Limits and evidence for them (`trust/checks/decide.ts`)
Measured on 25 public photographs, 253 pairs, with exactly the files in `apps/api/models`:

| Likeness limit | same person accepted (30 pairs) | different person accepted (223 pairs) |
|---|---|---|
| 0.36 | 30 | 1 |
| **0.50 (used)** | **30** | **0** |
| 0.60 | 29 | 0 |

Different people scored 0.39 at most, the same person 0.54 at least. Below 0.38 = "does not match", between = "not sure" (offers a reviewer). The set is **small** and mostly well-lit adults: it does not show equal accuracy for every skin tone, age or camera. The published result of the model is 99.3 % on the LFW benchmark. Measure again with real use before trusting it further. Turn limit 0.12: a flat photo moved 0.03 at most, the simulated heads 0.13 to 0.21. **Not measured with real people turning in front of a phone.**

## Documents
Passport, or national card (both sides). The printed lines (ICAO 9303: TD1, TD2, TD3) are read on our server; every check digit must agree. Age uses the full calendar date. Names are compared in any order, without accents, Cyrillic transliterated. The reviewer sees the pictures and these results, types the birth date once, and decides.

- Correct check digits show that the characters were read correctly. Anyone can compute them: they do **not** show that a document is genuine.
- If the lines say **under 18**, the account is closed to other members at once (`age_hold`): search, suggestions, nearby, paths, requests, invitations and the profile. A reviewer cannot overrule the lines alone; an administrator can.
- A photograph cannot prove a document genuine. Only a chip check could (below).
- One document confirms one account. Kept for that: an HMAC of country and number, with a key outside the database.

### When something is unclear (added 2026-12-24)
| Case | What happens |
|---|---|
| Printed lines or the printed photo unclear | the case stays open, one clearer picture is asked for (`POST /v1/checks/document/again`), the live pictures and the other side are kept; after two tries a reviewer gets what there is |
| Printed photo too small, blurred, dark or shiny | the comparison says "cannot tell", never "someone else" |
| The date the reviewer reads differs from the printed lines | refused (`DATES_DIFFER`), for administrators too. The date from the lines is kept only as a code bound to the case and removed with it |
| Connection lost while sending a live picture | the same picture is sent again, up to three times; the server recognises it and counts it once |
| App closed in the middle | the page opens where it stopped |
| Reading crashes or times out | back to the member with everything kept, never "rejected" |

The document camera shows an outline and one hint at a time (light, reflection, distance, steadiness) and takes the picture by itself when it looks sharp. Its limits are first guesses and have not been measured on a phone; the button and "choose a file instead" always work.

### Support level
Passports (TD3) and cards (TD1, TD2) are supported for **reading the lines only**. No country has a tested profile of its security features, so authenticity is judged by the reviewer alone. Not implemented on purpose, because nothing here has been measured and a wrong signal misleads a reviewer: automatic detection of edited text, replaced portraits, copies, screens and AI-made documents; holograms.

## Kept, and for how long
| What | Where | How long |
|---|---|---|
| Live pictures | server memory | until the comparison ends; up to three pictures for 10 minutes after a failure, so a person can be asked |
| Face numbers | memory of a separate process | never stored; the process ends 15 seconds after its last job |
| Document pictures, one to three live pictures, typed name or note | `case_files`, `review_cases`, AES-256-GCM, each bound to its case | until the decision (a database trigger deletes them), 14 days at most |
| Result, date, coded reasons | `trust_checks`, `verification_events` | with the account; history 2 years |
| Session facts (no pictures) | `live_sessions` | 30 days |
| Document fingerprint, photo hash | `document_prints`, `photo_prints` | with the account |

Birth date, document number and names from a document are never written anywhere, including logs and errors. Every opening of a case is written to `trust_audit_events`. Deleting the account deletes all of it. Database backups follow the provider's schedule.

## Signals
`integrity_signals`: same photo file, very similar photo, document on another account, many failures, an old picture sent again, a photo changed within a day of confirming, a camera program. They only appear to reviewers, never say which other account, and never restrict anybody. A picture hash finds the same picture, not the same person. There is no face search of any kind.

## Running it
- **Database:** apply `database/migrations/0058_trust_checks.sql`, then `0059_live_person.sql` (row level security is included). Until then the app shows the old Verification page.
- **Settings:** `EVIDENCE_ENCRYPTION_KEY` and `IDV_FINGERPRINT_KEY`. Both are needed for documents: without one the check is not offered. Look for `checks.config` in the start-up log (it says only whether each is there). `PHOTO_CHECKS=false` switches the photo and document checks off without a new release.
- **Reviewers:** staff role `identity_reviewer` or `admin`. Admin > Verification. Emails tell them when a case waits. An appeal goes to somebody else when there is somebody else.
- **Load:** pictures are read in a separate process with low priority, one job at a time, up to 6 waiting. Measured here: at most 238 MB and 3.5 seconds of processor time for a photo check. The API used 98 to 177 MB on Render on 2026-12-23, so both fit in 512 MB, without much room. Render's free plan gives 0.15 of a processor: expect roughly **25 seconds for a photo check, up to a minute for a document**, during which the rest of the API is slower. **Not measured on Render.** If the service runs out of memory, switch it off with `PHOTO_CHECKS=false`, or run it elsewhere: `vision/client.ts` has a small interface (`Vision`) for that.

## Models and libraries
| Part | Licence of code | Licence of the model | Note |
|---|---|---|---|
| YuNet (finds a face) | MIT | MIT | input made smaller, 640 to 320 |
| SFace, int8 (compares) | Apache-2.0 | Apache-2.0 | the paper trains on collections of celebrity photos (MS1MV2, VGGFace2, CASIA-WebFace). Those collections have research terms, and whether that reaches a model trained on them is legally unsettled |
| Tesseract, `ocrb_int` (reads the lines) | Apache-2.0 | Apache-2.0 | |
| onnxruntime-web, jpeg-js, tesseract.js-core | MIT, BSD-3-Clause, Apache-2.0 | | versions pinned |

Rejected: InsightFace models, because their weights are for non-commercial research only. Files are in the repository, checked by SHA-256 at start, and nothing is downloaded while running.

## Passport chip (added 2026-12-24; tested with chips made by OpenSSL, NEVER WITH A REAL PASSPORT OR PHONE)
Optional, after the document picture, in the Android app only. `plugins/chip` opens the chip (PACE, otherwise BAC) with the number and dates printed on the document and carries the bytes. `trust/checks/chip.ts` on the server judges them; the phone is never believed.

| Question | How | If not |
|---|---|---|
| Is the data unchanged? | hash of each data group against the signed list (EF.SOD) | `hash_mismatch` |
| Who signed the list? | signature checked with the signer's certificate (RSA, RSA-PSS, ECDSA) | `signature_invalid` |
| Is the signer the country's? | certificate chain to a country certificate from the loaded master list, same country as in the printed lines | `unknown_issuer`, `country_mismatch`, `trust_list_missing` |
| Is it the original chip? | Active Authentication: the chip signs a one-time number from the server | `not_supported` for many passports |
| Is it this passport and this person? | number and birth date against the picture; chip photo against the live picture | shown to the reviewer |

- A genuine chip never approves by itself: the reviewer still decides. If chip and page disagree, only an administrator can approve.
- "Genuine" means genuine data. Without Active Authentication a copied chip is possible; the face comparison is what stands against that.
- Nothing from the chip is stored. The chip's key and the one-time number are in memory for 15 minutes.
- Country certificates: the server fetches the German Master List from bsi.bund.de by itself (`chipSources.ts`): three minutes after start, then monthly; cancelled certificates weekly, from the address each country prints inside its certificate. Signatures are checked before anything is saved, and a wrong file never replaces a good list. Admin > Verification > Passport chips shows every country, `Update now`, and loading by hand. Off switch: `CHIP_UPDATES=false`. Lists older than 400 days are not used.
- ICAO's own collection is **not** used: its terms allow non-commercial use only. Countries that publish cancelled certificates only there show as "no list".
- The first real download happens on the server; it could not be tried where this was written.
- The reviewer sees whether a current list of cancelled certificates was there.
- **Not done:** Chip Authentication, deviation lists. Fingerprints are never read.
- Needs a **new APK**. JMRTD is LGPL (see THIRD_PARTY_NOTICES). GitHub builds the Android app on every change (job `android`) and checks that the reader is inside.

## Printed text and picture facts (added 2026-12-24)
- The rest of the page is read too, and the reviewer sees whether number, surname, birth date and expiry were also found there. "?" means not found, which is common.
- Facts for the reviewer: where the picture came from and whether the file names an editing program, both noted by the server (docs/DOCUMENTS.md); hardly any colour. Easy to avoid, so they are reasons to look, never a result.
- After the document picture three smaller ones are taken while it is tilted (skippable; none for a chosen file). The reviewer sees shiny marks change, or not. The computer only says "same photo" or "please look".
- If a second, smaller face is on the page it is compared with the main photo. Only "same" is ever said; a faint print is hard to compare.
- The reviewer can enlarge every picture and has a short list of what to look for (swapped photo, copy or screen, changed text, AI).
- **Still no automatic verdict** on skilled forgeries, holograms, screens or AI-made documents. There are no known error rates for real documents here, and security patterns look like screen patterns. A person decides; the chip is the strong proof.

### Where it works
| | Android app | Website on Android | Website on iPhone | Computer |
|---|---|---|---|---|
| Live person, photo, document, tilt, review, stars, bugs | yes | yes | yes | yes, with a camera |
| Passport chip | yes, new APK | no: browsers cannot | no: needs an iPhone app, which does not exist | no |

This table is what the code is written for. The website column was tested in Chrome at phone size. No real iPhone, Android phone or Safari was used.

## Before a public launch
- Kyrgyz Republic: the Digital Code (No. 178 of 31 July 2025) replaced the 2008 personal data law in February 2026, and Cabinet Resolution No. 384 of 2 June 2026 sets protection requirements. **Nobody has assessed Olora against them.** Ask a lawyer about face images as sensitive data, the form of consent, storage abroad (Render in Singapore, Supabase) and any notification duty. Members elsewhere bring their own country's rules.
- Consent in the app is recorded (`consent_version`), but consent alone may not settle these questions.
- Try it on real phones with people of different ages and skin tones, in poor light.
- Write down who reviews, how they are trained, and what they do with a suspected forgery.

## Gender
Optional words a person chooses about themselves (`profile_gender`), hidden unless they show it to their connections. Nothing checks, guesses or uses it.
