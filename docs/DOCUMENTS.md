# Government documents, and people without one

A passport is one possible document, never a requirement. Code: `trust/checks/documents.ts` (the list), `service.ts` (rules), `barcode.ts`, `mrz.ts`, `printed.ts`, `chip.ts`. Database: 0064.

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
| Driving licence, EU model | the same, and GB | dates only | reviewer types number, dates | no |
| Driver's license | US, CA | barcode on the back (AAMVA) | printed text | no |
| Driving licence | IN | dates only | reviewer types number, dates | no |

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
