// Browser e2e: a session the server no longer accepts (expired or revoked) sends the person to sign in, with a plain message, never a broken screen.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const p = await t.person('sessionx'); await t.register(p, 'Sess Ion', 'sess.ion');
await p.page.waitForSelector('.tabs');
// the stored token stops being valid on the server
await p.page.evaluate(() => { const k = 'wcim.session', v = JSON.parse(localStorage.getItem(k)); v.token = 'x'.repeat(40); localStorage.setItem(k, JSON.stringify(v)); });
await t.tab(p, 'Profile');
// Let the 401 handling (and the history.go() it may trigger) finish first: a reload issued while that traversal is pending is aborted by the browser (ERR_ABORTED, ~1 in 4 runs before this wait).
await p.page.waitForLoadState('networkidle'); await p.page.waitForTimeout(1100);
await p.page.reload();
await p.page.waitForSelector('#signinForm, [data-step=signin], input[type=password], button:has-text("Continue with Google")', { timeout: 20000 });
assert.equal(await p.page.locator('.tabs').count(), 0, 'the signed-in screens are gone');
assert.equal(await p.page.evaluate(() => localStorage.getItem('wcim.session')), null, 'the dead token is removed');
await t.stop(); t.done('E2E session');
