// Post-redesign quality journey: the introduction lifecycle (every state a person can see), duplicate-submission protection, search and directory failure and retry,
// Orb selection and list parity, and the Trust Center's honest dates. Real app, real PostgreSQL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
async function join(key, display, uname) {
  const p = await t.person(key); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const sql = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-t', '-A', '-c', q]).toString().trim();
const ana = await join('qana', 'Ana Quality', 'q.ana'), bo = await join('qbo', 'Bo Quality', 'q.bo'), cy = await join('qcy', 'Cy Quality', 'q.cy');
await connect(ana, bo); await connect(bo, cy);
const ask = async (p, uname, note) => {
  await t.lookup(p, uname); await t.click(p, 'Yes, this is them'); await t.click(p, 'Request introduction'); await p.page.click('button[data-do=ask]'); await p.page.waitForSelector('#composeForm');
  await p.page.fill('#ms', note); await p.page.click('#composeForm button[type=submit]'); await t.see(p, 'Request sent');
};
const inbox = async (p) => { await p.page.reload(); await t.tab(p, 'Introduction'); await p.page.waitForSelector('[data-intro]'); };

// ---- new request -> waiting for the connector: each person is told what happens next
await ask(ana, 'q.cy', 'Hello Cy, a short note to introduce myself properly.');
await inbox(ana); await t.see(ana, 'Waiting for Bo Quality to decide whether to pass it on');
assert.equal(await ana.page.locator('button[data-act=connector_accept]').count(), 0, 'the requester has no connector action');
assert.equal(await ana.page.locator('button[data-act=requester_cancel]').count(), 1, 'the requester can cancel');
await inbox(bo); await t.see(bo, 'Needs your answer'); await t.see(bo, 'If you accept, the request goes to Cy Quality, who then decides separately');
assert.equal(await bo.page.locator('button[data-act=target_accept]').count(), 0, 'the connector cannot answer for the recipient');
await bo.page.click('button[data-act=connector_accept]'); await t.see(bo, 'Passed on');
// ---- waiting for the recipient
await inbox(cy); await t.see(cy, 'Needs your answer'); await t.see(cy, 'If you accept, you and Ana Quality are introduced');
assert.equal(await cy.page.locator('button[data-act=connector_accept]').count(), 0, 'the recipient cannot answer for the connector');
await inbox(ana); await t.see(ana, 'Waiting for Cy Quality to agree. Nothing is shared until they do');
assert.ok((await ana.page.locator('ol.track li.done strong').allInnerTexts()).some((x) => /Bo Quality agreed to pass it on/.test(x)), 'what has already been approved is shown');
// a second tap cannot submit twice
await cy.page.reload(); await t.tab(cy, 'Introduction'); await cy.page.waitForSelector('button[data-act=target_accept]');
await cy.page.evaluate(() => { const b = document.querySelector('button[data-act=target_accept]'); b.click(); b.click(); b.click(); });
await t.see(cy, 'You are introduced'); await cy.page.waitForTimeout(500);
assert.equal(await cy.page.locator('[role=alert]').count(), 0, 'no error from the repeated taps');
assert.equal(sql(`select count(*) from introduction_requests i join users u on u.id = i.requester_id where i.status = 'accepted' and u.username = 'q.ana'`), '1', 'exactly one introduction was accepted');
// ---- completed
await inbox(ana); await t.see(ana, 'Introduced.'); assert.ok(!(await ana.page.content()).includes('@example.test'), 'no contact details are exposed');

// ---- cancelled by the requester
await ask(ana, 'q.cy', 'A second request that I will withdraw again.');
await inbox(ana); await ana.page.click('button[data-act=requester_cancel]'); if (await ana.page.locator('dialog.sheet button[data-sheet=yes]').count()) await t.yes(ana); await t.see(ana, 'Request cancelled');
await inbox(ana); await t.click(ana, 'Declined or expired'); await t.see(ana, 'The requester cancelled this. Nothing was shared'); assert.equal(await ana.page.locator('ol.track li.end:has-text("Cancelled by the requester")').count(), 1);
await t.shot(ana, 'intro-cancelled');
// ---- expired (the server's own status, set directly because the clock cannot be moved here)
await ask(ana, 'q.cy', 'A third request that nobody answers.');
sql(`update introduction_requests set status = 'expired', decided_at = now() where status = 'pending_connector'`);
await inbox(ana); await t.click(ana, 'Declined or expired'); await t.see(ana, 'No answer arrived in time, so this ended'); await t.see(ana, 'You can send a new request');
await inbox(bo); await t.click(bo, 'Declined or expired'); await t.see(bo, 'The requester can send a new request'); assert.equal(await bo.page.locator('button[data-act=connector_accept]').count(), 0, 'no action is offered on an ended request');
await t.noSideScroll(ana, 'introduction states');

// ---- Find people: a failed list says so and offers a retry; the retry works
let fail = true; await ana.page.route('**/v1/discover/directory', (r) => (fail ? r.abort('failed') : r.continue()));
await ana.page.reload(); await ana.page.waitForSelector('.tabs'); await t.tab(ana, 'Discover'); await ana.page.waitForSelector('[aria-label="Everyone on Olora"] [role=alert]'); await t.see(ana, 'Try again');
fail = false; await ana.page.click('button[data-do=dirRetry]'); await ana.page.waitForSelector('[aria-label="Everyone on Olora"] .result'); assert.equal(await ana.page.locator('[aria-label="Everyone on Olora"] [role=alert]').count(), 0, 'the error is gone after a good retry');
await ana.page.unroute('**/v1/discover/directory');

// ---- Orb: the canvas and the list carry the same people; a mode change never keeps the old selection
await t.tab(ana, 'Connections'); await ana.page.waitForSelector('canvas.orb3d');
const names = async () => (await ana.page.locator('#orbList .orb-item strong').allInnerTexts()).map((x) => x.trim()).sort();
await ana.page.click('summary:has-text("List of")');
const all = await names(); assert.deepEqual(all, ['Bo Quality'], 'one confirmed connection (an accepted introduction is not a connection)');
assert.match(await ana.page.getAttribute('canvas.orb3d', 'aria-label'), /^1 person you are connected to/, 'the picture says how many; the list under it says who');
await ana.page.click('.orb3d-moods button:has-text("Recently connected")'); await ana.page.waitForSelector('.orb3d-moods button.on:has-text("Recently connected")');
assert.deepEqual(await names(), all, 'everyone was connected within 30 days, so the list matches');
await ana.page.click('.orb3d-moods button:has-text("Connection timeline")'); await ana.page.waitForSelector('.orb3d-moods button.on:has-text("Connection timeline")');
assert.deepEqual(await names(), all); assert.match(await ana.page.textContent('.orb3d-sub'), /^1 person/, 'no person stays selected after the mode changed');
await ana.page.click('#orbList .orb-item button >> nth=0'); await ana.page.waitForFunction(() => document.activeElement && document.activeElement.getAttribute('data-do') === 'connMore'); // the list action opens that person's details and puts focus there
// ---- Home: while data loads the Thread says so (never a false quiet state); offline and server errors say so and offer a retry
let hold = true, release; const gate = new Promise((r) => { release = r; });
await ana.page.route('**/v1/connections**', async (r) => { if (hold) await gate; return r.continue(); });
await ana.page.addInitScript(() => { try { localStorage.removeItem('olora.cache'); } catch (e) { /* none */ } }); // a first load with nothing saved
await ana.page.reload(); await ana.page.waitForSelector('.home-moment');
assert.equal(await ana.page.locator('.home-moment').getAttribute('data-mood'), 'loading', 'loading, not quiet'); await t.see(ana, 'Loading your network');
assert.equal(await ana.page.locator('.home-moment[data-mood=quiet], .home-moment[data-mood=empty]').count(), 0);
hold = false; release(); await ana.page.waitForFunction(() => document.querySelector('.home-moment')?.getAttribute('data-mood') !== 'loading'); await ana.page.unroute('**/v1/connections**');
await ana.page.route('**/v1/**', (r) => r.abort('failed')); await ana.page.reload();
await ana.page.waitForTimeout(1500); await t.see(ana, 'Try again');
assert.equal(await ana.page.locator('.home-moment[data-mood=quiet], .home-moment[data-mood=empty]').count(), 0, 'an unreachable server is never shown as a quiet or empty network');
await ana.page.unroute('**/v1/**'); await ana.page.reload(); await ana.page.waitForSelector('.home-moment');

// ---- Verification: one line per check, each with one plain state, and nothing opens by itself
await t.trust(ana, 'Verification'); await ana.page.waitForSelector('.v-list'); const states = await ana.page.locator('.v-row .pill').allInnerTexts();
assert.ok(states.length >= 1 && states.length <= 3 && states.every((s) => ['Not verified', 'Verified', 'Under review', 'Action needed', 'Unable to verify'].includes(s.trim())), states.join()); assert.equal(await ana.page.locator('.v-body').count(), 0);
await t.shot(ana, 'trust-community');
assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); console.log('E2E quality PASSED');
