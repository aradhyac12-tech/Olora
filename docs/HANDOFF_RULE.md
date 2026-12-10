# Hand-off rule (strict)

1. After every finished stage or feature, run `scripts/handoff.sh <name>` and send the zip. Never wait for the end.
2. Before any long step (full test run, large refactor) the latest work must already be in a delivered zip.
3. When the working context is running low, stop starting new work. Package, send the zip, and write the status (PASS/FIXED/PARTIAL/BLOCKED/NOT TESTED) before anything else.
4. A hand-off message always lists: what is done, what is not, the exact next step.
5. Never put secrets in the zip (`.env` is excluded by the script).
