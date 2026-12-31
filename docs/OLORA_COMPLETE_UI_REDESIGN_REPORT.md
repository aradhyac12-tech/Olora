# OLORA UI redesign — report (partial, honest)

Date 2026-12-07. Everything below was run locally in a headless Chromium on the sandbox; no real device, no screenshots were generated for this change.

## What already existed (verified in code, not rebuilt)
Home already shows real "People worth knowing" suggestions from `/v1/discover/people` (shared `personCard`), a Living Thread line, and recent activity; discovery lives inside Connections. Four tabs unchanged.

## Implemented and tested locally
1. **Sign-up step for university and occupation** (`web/app.js` `aboutStep`, `aboutForm`): new step 4 of 5 after privacy, before "Start with someone you know". University + your relation and occupation, both optional; saved through the existing education/occupation APIs as self-declared. "Skip for now" is available.
2. **Complete-your-profile prompt on Home** for people who have neither an education nor an occupation record; "Add details" opens Trust → Education, "Not now" hides it for that account on that device.
3. **Start an introduction inside Introduction**: new "Start an introduction" button opens the existing people search, profile card, route and request form inside the Introduction tab (no tab switch); Back returns to the inbox. The "Find a person" redirect button and the "Who are you trying to reach?" copy were removed.
4. Stepper CSS and e2e journeys updated for 5 steps. New e2e assertions: about step appears, Home prompt appears after skipping, in-place introduction start.
Tests run locally: typecheck clean; unit 265/265; full browser e2e journeys all passed (university … cookie); web build ok.

## NOT done (do not treat as complete)
Contact discovery root cause and native Android/iOS retrieval (no device or native bridge was inspected or tested); location/nearby/Bluetooth permission rework and removal of the in-app switches; Home/Connections visual re-layout, shared-component audit, Profile progressive disclosure, further copy audit, responsive/accessibility sweeps, and **all screenshots**. No real-device testing.

## Known limitations
The Home prompt checks `/v1/university/me`; where that feature is off the prompt simply does not appear. The about step uses a flat university list (no faculty/programme selection in sign-up; those remain in Trust → Education). Dismissal of the prompt is local to the device.

## Contact discovery — investigation (added)
Traced in code: permission check/request (`@capacitor-community/contacts`, READ_CONTACTS declared by `plugins/contacts`) → `getContacts` → `web/contacts.js` collect/normalise (libphonenumber, E.164) → SHA-256 → `/v1/finding/contacts` → server HMAC matching. The chain is consistent; **I could not run the native plugin, so the real failure on a device is not confirmed.**
Most probable cause found: phone numbers saved in national format (e.g. `0700 123 456`) are skipped unless a region is known, and the region fell back only to the phone's *language* (often `en-US`, wrong for KG/IN users, or absent). Result: "nothing to check" although permission was granted.
Fix (`web/network.js` `ownRegion`): region now = the person's saved choice, else the country of their OWN saved mobile number, else the device language. Never an IP guess. Unit test added (national numbers read with KG/IN region, skipped with no region, duplicates removed). Tested: Node unit test only. **Not tested on a device.** Permission-state rework and removal of the extra switches are still not done.

## Permission architecture (reviewed in code, copy trimmed)
- Verified by reading the manifests: no Bluetooth or Nearby-Devices permission is declared or requested anywhere; nothing scans for devices. Nearby is location-based only.
- Contacts and location are asked only after the person presses the action (`gate()`), with a one-line reason first; the OS answer is re-read each time (`checkPerm`), and a denial shows an "Open phone settings" action. There is no in-app switch that pretends to control the OS permission.
- The remaining switches on this screen are consent, not OS permission, and were kept on purpose: "By my confirmed email", "By my verified phone" (whether others can find you through their contacts) and "Let people nearby see me" (turning it off removes your area immediately). Their labels and helper text were shortened.
- Open finding: the location plugin manifest declares ACCESS_FINE_LOCATION although only ~1 km rounding is shared. Dropping it would need a device test of the Capacitor geolocation permission flow, so it was not changed.
- Not tested on a device.

## ON/OFF switches removed from "People you may know"
The three checkboxes (email, phone, nearby) are gone. Nearby is now a single "Find people near me" button (it enables Nearby for the account, then asks for location access); while it is on, "Stop sharing my area" removes the area at once. Findability through others' contacts sits in a collapsed "Who can find me through contacts" section: each row states the current state in words with one "Stop"/"Allow" button. Consent withdrawal is kept deliberately (privacy requirement), only the switch controls were removed. Other switches (privacy, per-connection introductions, notifications) are real account settings and were not touched. Tested locally: e2e contacts, ux, a11y, a11y2, relationships, home, nav passed; not on a device.
