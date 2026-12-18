# Connecting Didit (passport identity verification)

Didit (didit.me) is the chosen provider: no card needed to start, a free sandbox, and on the free plan about $10 of credit per month (a full ID check costs about $0.33, ID document alone about $0.15; checked 16 Dec 2026, prices change). Passport + selfie + face match happens on Didit's page: **OLOra never receives the images or the passport number**, only the result.

## Steps (you do these, I cannot create accounts)
1. Create an account at business.didit.me. Use the sandbox first.
2. Create an application and a **workflow** with ID Verification + Passive Liveness + Face Match. Copy the **API key** and the **workflow id**.
3. Console > Webhooks: add `https://<your-api-host>/v1/idv/didit`, event `status.updated`. Copy the **webhook secret**.
4. On Render (API service) set: `IDV_PASSPORT_PROVIDER=didit`, `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET`, `IDV_FINGERPRINT_KEY` (`openssl rand -hex 32`, keep a backup), optional `IDV_RETURN_URL` (https page to return to after the check). `EVIDENCE_ENCRYPTION_KEY` already exists.
5. Apply migrations 0049, 0050 and 0051 (0051 adds only the Didit session id), redeploy.
6. Test in the sandbox with Didit's test scenarios, then switch the three Didit values to production ones.

## How it is protected
- The webhook proves who sent it (X-Signature-V2, HMAC-SHA256, 5 minute window, constant-time compare). It only **triggers** a check: OLOra then fetches the decision from Didit with its own API key, and only that decision counts. An edited or forged webhook cannot verify anyone.
- Verified only if: session Approved, a PASSPORT approved (ID cards are refused), every liveness and face-match step approved, and the name and date of birth match what the person entered. Name close-but-not-exact goes to "needs a closer look"; anything else fails closed.
- The passport number from the decision is turned into a one-way fingerprint plus the last four characters, so one passport cannot verify two accounts. The number itself is not stored.
- Replayed events are harmless; Didit retries are supported (503 on a missing decision).

## What is NOT proven
Tests use a stand-in for Didit's HTTP answers written from its published v3 documentation. The code has not talked to Didit's live service. Run the sandbox end to end before trusting it; if a field name differs, the fix is in `apps/api/src/trust/idv/didit.ts` (`mapDecision`). Didit's own pricing and free allowance may change.

## Legal
Didit processes passport images and biometrics (face match). Under Kyrgyz personal-data law and for any user in the EU/India, you must name Didit in your privacy policy, sign Didit's data-processing terms, and check where it stores data. The in-app consent text already names Didit.
