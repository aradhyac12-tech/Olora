# Government documents, and people without one

A passport is one possible document, never a requirement. Code: `trust/checks/documents.ts` (the list), `service.ts` (rules), `barcode.ts`, `mrz.ts`, `printed.ts`, `chip.ts`. Database: 0064, 0065.

## What the audit found (2026-12-24)
| Place | Passport-only assumption | Now |
|---|---|---|
| Database, API, form | only `passport` and `national_id` | also driving licence, residence permit, travel document, and the issuing country |
| Cards without printed lines | went to a reviewer, but **nothing stopped one card from confirming two accounts, and nobody had to look at the expiry date** | the reviewer types number and expiry; they are used once and not saved |
| Birth date without lines | one reading only | software looks for the typed date in the printed text; if it does not find it, the reviewer must look again |
| Document code | depended on how the document was read | the same for a card sent as "ID" or "permit", read by software or by hand |
| India | an Aadhaar picture could be sent as "ID card" although `IDV_INDIA_DATA_ASSESSMENT_DONE` is off | not accepted, and the form says so |
| Chip | worded for passports | any document that follows ICAO 9303: ID cards and residence permits too |

## What can be sent
| Document | Countries | Read by software | Second reading | Chip |
|---|---|---|---|---|
| Passport | all | printed lines | printed text | yes |
| Refugee, stateless or other travel document | all (one standard) | printed lines | printed text | yes |
| National ID card | all, except where there is none (US, GB, CA, AU, NZ, DK, IE) and India | printed lines if the card has them; otherwise by hand | printed text | if ICAO |
| Residence permit | EU and EEA countries in the list | printed lines | printed text | yes |
| Driving licence, EU model | the same, and GB | numbered fields, read twice (`page.ts`) | nothing when both readings agree; otherwise number, dates | no |
| Driver's license | US, CA | barcode on the back (AAMVA) | printed text | no |
| Driving licence | IN | labelled fields, read twice (`page.ts`) | nothing when both readings agree; otherwise number, dates | no |

Everything else is not listed and cannot be sent. **A reviewer decides every case.** Software never says that a document is genuine; only a signed chip proves its data.

**No profile has been tried with a real document of its country.** The tests use made-up specimens. Before announcing a country, try several real cards of it, old and new.

### Known limits
- The text reader knows Latin letters only. Cyrillic, Arabic, Devanagari and others are read by the reviewer. Names in the lines are in Latin letters and are compared with transliteration.
- Dates in other calendars (Buddhist, Persian, Hijri) must be converted by the reviewer.
- The Kyrgyz card may ask for a PIN before it opens its chip. Not tried.
- The Russian internal passport and Indian Aadhaar, PAN and voter cards are not supported.
- The licence barcode is not signed. It shows only that front and back agree.

### To add a document
Write a profile in `documents.ts`, try real examples of every version in use, write down what cannot be checked, add it to `documents.unit.test.ts`. Never copy a neighbour's profile.

## A photo from the gallery
For people who do not have the document with them. It is the same check, case, storage and reviewer. Code: `vision/kind.ts`, `vision/prepare.ts` (worker), `trust/checks/source.ts`, `service.ts`; Android: `plugins/gallery`. Database: 0065.

1. After "I agree", `POST /v1/checks/document/import` takes **one original file** (8 MB at most). The server looks at its bytes, not its name: JPEG, PNG, WebP, HEIC. The picture worker opens it, turns it upright, cuts what the member marked, makes it at most 2000 px and 3 megapixels, and drops all other data in the file. Nothing is improved or invented.
2. The answer is a plain JPEG, hints (small, blurred, dark, reflection) and a **sealed note**. The server keeps nothing at this point.
3. The picture and its note go into the existing document request. The note is opened only for the same member, the same side and the same SHA-256, for two hours.

**Camera pictures** get a ticket when Olora's camera opens (one use, ten minutes) and are named by SHA-256 the moment they are taken. A ticket counts for one picture and a note for one case; that is remembered in the database (`rate_limit_buckets`, one-way codes only), so it also holds after a restart and with several servers. The same request sent again gets the same answer. **Without a valid note a picture counts as `gallery_import`** and the reviewer reads "Not known". `fromFile` and `edited` from older apps are accepted and ignored.

**What the note cannot do:** a changed app can still push a file through the camera way. No web page or ordinary app can prove that a lens saw a document. So a camera note never confirms anything either; the live pictures and the reviewer do.

| Limit | Value |
|---|---|
| Pixels before opening | JPEG 64, PNG 40, WebP 25, HEIC 17 million. The phone makes larger photos smaller first where it can |
| Memory a file may ask for | 120 MB for the whole picture. Progressive JPEG (about 40 million pixels, 20 million with full colour), JPEG with separate colour scans, and interlaced or 16-bit interlaced PNG are measured from their header, read the way the decoder reads it. A header that cannot be followed counts as the most the picture could need, never as ordinary. HEIC library: 200 MB. More than that: "too large", and the phone makes a smaller copy by itself |
| Shortest side afterwards | 400 px; below 700 px only a hint |
| At the same time | four uploads being received, two waiting, one picture opened. The fifth is told "busy" before it is read |
| Measured in this workspace (not on Render) | highest memory of the opener process: 144 MB for a 50 megapixel JPEG, 204 MB for a 12 megapixel HEIC; 0.1 to 1 second on a fast processor. Render's free plan has far less processor time, so expect several seconds |

- **Before 2026-12-27** a 2 MB progressive JPEG took 488 MB and a 0.3 MB PNG 449 MB. Now at most 265 MB in the same test (tests: `pictures.unit.test.ts`).
- **Android 7 and 8** have no `ImageDecoder`: the plugin opens the photo at a half or a quarter with `BitmapFactory` and turns it upright. Not tried on a phone.
- **Cut-off documents are not detected.** The form asks the member to look at the four corners.
- Front and back alike, or swapped: asked for again, at most twice, then a person looks. The very same file on both sides is refused; the same file waiting on another account is a signal for the reviewer.
- A photo that lost its data in a messenger is normal and never a reason to refuse. "Names an editing program" is easy to remove, so its absence means nothing.
- Very large photos are made smaller on the phone first; then the server cannot see which program the original named.

## Digital identity
| | Decision | Why |
|---|---|---|
| Signed chip of a passport, ID card or residence permit | **built** | a government signature, checked against official certificates; expired, cancelled, unknown and changed ones are refused |
| EU Digital Identity Wallet (OpenID4VP) | not built | a service must first register in the EU country where it is established and gets a certificate for its requests; Olora has neither |
| Mobile driving licence (ISO 18013-5) | not built | needs the issuing states' certificates and their terms; no issuer available to test with |
| Aadhaar signed QR code or app | not built | needs the legal assessment first, UIDAI's certificate and a real sample; sources disagree about whether registration is needed |
| Tunduk (Kyrgyzstan) | not built | no public way found for a private service to check it; ask the operator |
| W3C credentials from anyone | not built | a signature means nothing without a list of issuers to trust |

A screenshot, PDF or receipt is never accepted as a digital credential. When one of these becomes possible, its issuers belong in a list only Olora controls, never one sent by the applicant.

## No document
The form has "I have no document". It says that the account keeps working, what to do after a loss, and that people who know them can show social trust: confirmed connections and communities, which already exist. Those never touch identity or age: there is no code path from them to `trust_checks` or `identity_checks`, and a test checks it. Nothing is recorded about someone who has no document, and others see nothing.

**18+:** everyone still has to declare it when joining. A confirmed age is optional today; no feature requires it. If that should change, it needs a rule on the server and a decision by the owner.
