# Contacts permission and Google Play policy (investigated 2026-12-03)

Sources read: Google Play Console Help, "Contact Permissions policy" (support.google.com/googleplay/android-developer/answer/16935362) and the Android Developers Blog posts of 24 March and 15 April 2026.

## What the policy says

* Apps targeting Android 17 (API 37) or later may request `READ_CONTACTS` only if the system **Contact Picker** is not sufficient for core functionality, and must complete a declaration in Play Console.
* Listed as common legitimate uses: friend finder / friend matching or lookup. Not permitted as a reason: sharing, inviting or referring, choosing a contact to transact with.
* Compliance became mandatory for apps targeting API 37+ on 28 October 2026 (already in force).
* The Contact Picker (`Intent.ACTION_PICK_CONTACTS`, Android 17+) returns only contacts the person chooses and can return email and phone fields.

## What Olora does today

* The app is built with Capacitor 8 and the builder's target SDK (36 in `plugins/*/android/build.gradle` defaults). The policy's API 37 gate therefore does **not yet apply**, but it will when the builder targets 37.
* `READ_CONTACTS` was declared inside the location plugin. It is now in its own plugin (`plugins/contacts`, `olora-contacts`), so it can be declared, justified and removed on its own. The community contacts plugin's own manifest declares no permission, so the app must declare it.
* The permission is requested only after the person taps "Look through my contacts" and sees the explanation; a refusal is respected (no repeated prompts, a Settings link instead).

## Is broad access justified?

Matching the **whole** address book is a friend-finder use, which the policy lists as eligible. But the Picker would satisfy a "pick the people I want to check" version, and the policy asks for the minimum scope. Recommendation:

1. Keep the broad-access path for the friend-finder feature and submit the Play Console declaration with: feature = "find people I know who are already on Olora"; why the Picker is insufficient = "the feature compares an entire address book against members; per-contact selection of hundreds of contacts is not workable"; data handling = fingerprints only, not stored (docs/contact-matching-security.md).
2. Add a Picker-based alternative (small native plugin using `ACTION_PICK_CONTACTS`) for Android 17+ and offer it first ("Choose people to check"). **Not implemented here**: it cannot be tested without an Android 17 device, and the brief required investigation before changing the manifest. Until then, the web-side scanner already accepts any list of contacts, so the Picker result can feed `OloraScan.collect` unchanged.

## Location

Capacitor 8's `BridgeWebChromeClient.onGeolocationPermissionsShowPrompt` requests `ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION` together and falls back to coarse on Android 12+, so both stay declared (removing fine would risk breaking the prompt, and this could not be tested on a device). Olora rounds the position to about 1 km on the phone before sending and does not track in the background. The Play "location button" / precise-location declaration is not required for approximate use.

## Not verified

No behaviour on a real Android device (permission prompts, Settings link, Picker) was tested in this phase.
