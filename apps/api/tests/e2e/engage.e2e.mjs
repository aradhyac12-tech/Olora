// Browser e2e, Slice 5.5: discover by need and by relationship, ask for an introduction with a purpose, follow its real progress to completion,
// decline path, and the weekly summary. Real app, real PostgreSQL. Usage: node engage.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
async function join(key, display, uname, opts = {}) {
  const p = await t.person(key); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  
  return p;
}
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const ava = await join('ava', 'Ava Moss', 'eng.ava'), carl = await join('carl', 'Carl Ito', 'eng.carl'), tess = await join('tess', 'Tess Ward', 'eng.tess', { findable: true });
await connect(ava, carl); await connect(carl, tess);

// ---- Tess publishes what she chooses to: optional, labelled, with its own switch
await t.tab(tess, 'Profile'); await tess.page.click('button.rowlink:has-text("Edit profile")'); await t.see(tess, 'Olora has not checked any of it');
await tess.page.fill('#ds', 'Biotechnology, Grant writing'); await tess.page.fill('#dh', 'Early-stage biotech strategy'); await tess.page.fill('#dge', 'MSc Molecular Biology'); await tess.page.check('#dgS'); await tess.page.check('#dsS'); await tess.page.check('#dhS');
await tess.page.click('#discForm button[type=submit]'); await t.see(tess, 'Saved'); await t.shot(tess, 'skills-interests'); await t.noSideScroll(tess, 'skills and interests');

// ---- Ava finds her by what she needs; the reason is stated, the intermediary is not named
await ava.page.reload(); await t.tab(ava, 'Discover');
const fit = await ava.page.evaluate(() => { const i = document.getElementById('un').getBoundingClientRect(); return i.bottom <= innerHeight; }); assert.ok(fit, 'search is still on the first screen');
await t.moreWays(ava); await ava.page.click('button.rowlink:has-text("Needs-based search")'); await ava.page.waitForSelector('#needForm');
await ava.page.selectOption('#nd', 'business'); await ava.page.fill('#nq', 'someone experienced in biotechnology startups'); await ava.page.click('#needForm button[type=submit]');
await ava.page.waitForSelector('#needForm .route.result:has-text("Tess Ward")'); await t.see(ava, 'self-declared'); await t.see(ava, 'Connected to you through two confirmed relationships');
const text = await ava.page.textContent('#needForm'); assert.ok(!text.includes('Carl Ito') && !text.includes('eng.carl'), 'the person in between is not named');
await t.shot(ava, 'discover-by-need'); await t.noSideScroll(ava, 'discover by need');
await t.tab(ava, 'Home'); await ava.page.waitForSelector('section.card:has-text("People on OLOra") .phcard:has-text("Tess Ward")'); assert.equal(await ava.page.locator('#moreFold section:has-text("People on OLOra")').count(), 0, 'not repeated in Discover');
// Cold start: the server is unreachable on the next launch. The saved people still show on Home (and no empty or error state replaces them).
await ava.page.route('**/v1/**', (r) => r.abort('failed')); await ava.page.reload(); await ava.page.waitForSelector('section.card:has-text("People on OLOra") .phcard:has-text("Tess Ward")', { timeout: 15000 }); await ava.page.unroute('**/v1/**');
assert.equal(await ava.page.locator('section.card:has-text("People on OLOra") .ph-why:has-text("self-declared")').count(), 0, 'a relationship reason is not labelled self-declared');

// ---- the request, with a purpose, then the real progress
await ava.page.click('section.card:has-text("People on OLOra") button[data-do=openProfile]'); await t.see(ava, 'Connect');
await t.click(ava, 'Yes, this is them'); await t.click(ava, 'Request introduction'); await ava.page.click('button[data-do=ask]'); await ava.page.waitForSelector('#composeForm');
await ava.page.selectOption('#pu', 'mentorship'); await ava.page.fill('#ms', 'I am starting a biotech company and would value your advice on grants.');
await ava.page.click('#composeForm button[type=submit]'); await t.see(ava, 'Request sent');
await t.tab(ava, 'Introduction'); await ava.page.waitForSelector('ol.track'); await t.see(ava, 'Purpose: Mentorship');
const stage = async (p, cls) => p.page.locator(`ol.track li.${cls} strong`).allInnerTexts();
assert.deepEqual(await stage(ava, 'done'), ['Request sent']); assert.deepEqual(await stage(ava, 'now'), ['Waiting for Carl Ito']);
assert.equal(await ava.page.locator('ol.track li.done:has-text("Introduction completed")').count(), 0, 'a pending request is never shown as completed');
await t.shot(ava, 'progress-waiting-connector'); await t.noSideScroll(ava, 'progress');
// Tess cannot see it until Carl agrees
await t.tab(tess, 'Introduction'); await tess.page.reload(); await t.tab(tess, 'Introduction'); assert.equal(await tess.page.locator('[data-intro]').count(), 0, 'the target sees nothing before the connector agrees');
// Carl decides
await carl.page.reload(); await t.tab(carl, 'Introduction'); await carl.page.waitForSelector('button[data-act=connector_accept]'); await t.see(carl, 'Purpose: Mentorship'); await t.shot(carl, 'needs-action');
await carl.page.click('button[data-act=connector_accept]'); await carl.page.waitForSelector('button[data-act=connector_accept]', { state: 'detached' });
await ava.page.reload(); await t.tab(ava, 'Introduction'); await ava.page.waitForSelector('ol.track');
assert.deepEqual(await stage(ava, 'now'), ['Waiting for Tess Ward']); assert.deepEqual(await stage(ava, 'done'), ['Request sent', 'Carl Ito agreed to pass it on']); await t.shot(ava, 'progress-waiting-recipient');
// Tess agrees
await tess.page.reload(); await t.tab(tess, 'Introduction'); await tess.page.waitForSelector('button[data-act=target_accept]'); await t.see(tess, 'If you accept'); await tess.page.click('button[data-act=target_accept]');
await ava.page.reload(); await t.tab(ava, 'Introduction'); await ava.page.waitForSelector('ol.track li.done:has-text("Introduction completed")');
await t.see(ava, 'Olora does not share anyone’s email or phone'); assert.equal(await stage(ava, 'now').then((x) => x.length), 0); await t.shot(ava, 'progress-completed'); await t.noSideScroll(ava, 'completed');
const everything = await ava.page.content(); assert.ok(!/@example\.test|\+91|\+996/.test(everything), 'no contact details are exposed');

// ---- the week, counted from what happened
await t.tab(ava, 'Home'); await ava.page.waitForSelector('section.card:has-text("Recent activity")'); await t.see(ava, 'introduction accepted');
assert.equal((await ava.page.textContent('section.card:has-text("Recent activity")')).includes('1 introduction accepted'), true); await t.shot(ava, 'your-week');
// notification preference: progress updates can be hidden; the setting is honest about what it does not cover
await t.tab(ava, 'Introduction'); await ava.page.waitForSelector('button.update'); assert.ok(await ava.page.locator('button.update').count() > 0, 'there is a real update to hide');
await t.tab(ava, 'Profile'); await ava.page.click('button.rowlink:has-text("Settings")'); await t.see(ava, 'Requests that need your answer are always shown'); await t.see(ava, 'Updates appear in the app');
await ava.page.uncheck('input[data-do=progressPref]'); await t.see(ava, 'Saved'); await t.shot(ava, 'settings-notifications'); await t.noSideScroll(ava, 'settings notifications');
await ava.page.reload(); await t.tab(ava, 'Introduction'); await ava.page.waitForSelector('[data-intro]'); assert.equal(await ava.page.locator('button.update').count(), 0, 'progress updates are hidden');
// someone with no network gets honesty, not invented people
const nia = await join('nia', 'Nia Park', 'eng.nia'); await t.tab(nia, 'Home'); await t.see(nia, 'Members who chose to be discoverable on OLOra'); await t.see(nia, 'Discoverable on OLOra'); assert.equal(await nia.page.locator(':text("Connected to you through")').count(), 0, 'no invented connection'); await t.shot(nia, 'empty-network'); await t.noSideScroll(nia, 'empty discover');
// ---- a declined introduction ends visibly where it stopped, and the person asking is told plainly
await connect(nia, carl);
await t.lookup(nia, 'eng.tess'); await t.click(nia, 'Yes, this is them'); await t.click(nia, 'Request introduction'); await nia.page.click('button[data-do=ask]'); await nia.page.waitForSelector('#composeForm');
await nia.page.fill('#ms', 'Hello, I would like to learn about your work.'); await nia.page.click('#composeForm button[type=submit]'); await t.see(nia, 'Request sent');
await carl.page.reload(); await t.tab(carl, 'Introduction'); await carl.page.waitForSelector('button[data-act=connector_decline]'); await carl.page.click('button[data-act=connector_decline]');
if (await carl.page.locator('dialog.sheet button[data-sheet=yes]').count()) await t.yes(carl);
await nia.page.reload(); await t.tab(nia, 'Introduction'); await t.click(nia, 'Declined or expired'); await nia.page.waitForSelector('ol.track li.end'); await t.click(nia, 'Completed'); assert.equal(await nia.page.locator('ol.track li.end').count(), 0, 'a declined introduction is not listed as completed'); await t.click(nia, 'Declined or expired'); await nia.page.waitForSelector('ol.track li.end');
assert.deepEqual(await stage(nia, 'end'), ['Carl Ito: Declined']); assert.equal(await nia.page.locator('ol.track li.done:has-text("Introduction completed")').count(), 0);
assert.equal(await nia.page.locator('ol.track li.done:has-text("Tess Ward")').count(), 0, 'the recipient never agreed'); await t.shot(nia, 'progress-declined');
await t.stop(); t.done('E2E engage');
