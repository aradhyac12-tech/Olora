# Working rules for this project
1. When working on an uploaded project zip, always deliver the updated zip at the end of the session (before tokens run out).
2. Never report a check as passed unless it was actually executed; label NOT RUN / SKIPPED explicitly.
3. Update HANDOFF.md and docs/test-report-*.md with exact results every session.
4. Concurrency claims need a test that fails when the lock/transaction is removed (mutation-check it and record the result).

## No screenshots in the project (standing rule)
Do not save screenshots or other test captures inside the repository or the delivered zip. Browser tests write them to a temporary folder (`E2E_SHOTS`), and `e2e-shots/`, `docs/screenshots/` and image captures are git-ignored and left out of every archive. Reports describe what a screenshot showed in words instead of storing the image.
