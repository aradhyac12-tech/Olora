# MyEDU verification (provider `myedu_oshsu`)

## What it does
1. The member adds an education record for Osh State University and presses **Verify through MyEDU**.
2. OLOra opens a session with a one-time challenge (hash stored, 60-minute expiry, one open session per record) and shows the instructions from the provider row, plus a button that opens `https://myedu2.oshsu.kg/` in a new tab.
3. The member signs in **on MyEDU**, obtains whatever official certificate the university makes available to them, and returns.
4. The member uploads the document with the challenge and the name as printed on it.
5. OLOra checks the bytes (type, size, structure, active content), pre-compares the name, encrypts and stores the file, and queues it for a person.
6. A reviewer decides. The member sees the status, any reason, and can withdraw, appeal or submit different evidence.

## What it does not do
No API, OAuth/SAML/OIDC, scraping, automated login, credential, cookie or token handling; none exists in the code (a test scans for outbound requests) and the database refuses to configure it. **Returning from MyEDU proves nothing**; the portal is only a link. It is not an official OshSU integration and is not endorsed by OshSU; the UI says so. Which certificate a student can get is the university's decision and varies; the instructions say so rather than assuming. I did not verify OshSU's actual certificate workflow from here; the instruction text is generic and an administrator should refine it (`verification_providers.instructions`).

## Evidence checks actually implemented
File type by content (PDF, JPEG, PNG), 100 B–6 MiB, structural validity, refusal of PDFs with JavaScript/launch actions or encryption, indicators (no signature present, incremental updates, modified after creation, general-purpose editor producer, embedded files, images cannot be verified), SHA-256 duplicate detection across accounts, name comparison with Cyrillic transliteration. **Not implemented:** OCR, issuer/date/faculty/status extraction, QR decoding, signature validation, malware scanning. A screenshot or photo can only reach `document_reviewed`.

## Identity binding
Challenge bound to the account and session; wrong, reused, expired or foreign challenges are refused. The name on the document is typed by the member and **again by the reviewer**; the server compares the reviewer's entry with the member's **verified OLOra identity name** when they have one, otherwise with the editable display name (recorded as the weaker basis `display_name`, which can support `document_reviewed` but never `institution_confirmed`): match, ambiguous (written reason required), mismatch (cannot approve). A matching name alone is never proof; `institution_confirmed` additionally needs independent proof.

## Re-verification and expiry
Reviewed/confirmed evidence is valid for at most 12 months. Overdue evidence is expired when the member's page loads and by the sweep job; the content is destroyed and the label stops being verified at once, even before the sweep. A member can start again after rejection, expiry, revocation or withdrawal (not while live evidence exists; early renewal is not built).
