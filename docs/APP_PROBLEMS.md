# The app reports its own failures

`web/health.js` (watcher), `plugins/health` (Android), `apps/api/src/admin/problems.ts` (server), Admin > App problems (`web/staff.js`), migration 0066.

| Kind | When | Told |
|---|---|---|
| Crash | the Android app closed by itself (Java or system part, start failure, too little memory while in use) | at once |
| Did not start | an application file failed while the app was opening | at once |
| Empty screen | the page had nothing on it and was drawn again | at once |
| Error | a mistake in our code, also one that only showed "Something went wrong" | at once |
| Freeze | the screen stood still for 5 seconds or more, or Android says "not responding" | from the third time |
| Server | the server answered 500 or 501 (not 502 to 504: it was asleep) | from the third time |
| Device | the daily check: storage, 3D graphics, free space, slow start | from the third time |

- **Never sent:** messages, names, contacts, typed text, documents. Email addresses, numbers, ids, long codes, what follows `?` in an address and quoted text are taken out twice: on the phone and on the server. Both use the same rules; change them together.
- **Sent:** the failed place in the code, the last 20 screens and buttons by their internal names, versions, phone model, Android and browser version, connection type, memory.
- **Linked to the account** when signed in, so that administrators see how many members have it. The screen shows only the number. Settings has a switch.
- **Limits:** 10 reports wait on a phone, for 14 days at most. A problem that repeats is counted. 30 an hour for each account, 60 for each address, 200 new kinds a day, 30 reports kept for each problem, 6 notices an hour.
- **Fixed:** the entry closes. It opens again, with a new notice, only when a newer web version reports it.
- **Not seen:** a phone that never opens Olora again, a phone that never has a connection, crashes on Android 10 and older that are not in Java code, and failures before this version.
