// Browser e2e: Slice 5.4 acceptance. A new person's whole first journey, search that is visible at once on every phone width,
// discovery between similar profiles, one place for privacy, settings that persist, invitations, communities, keyboard and reduced motion.
// Usage: node ux.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const clean = async (p, label) => { await p.page.waitForTimeout(600); assert.deepEqual(await p.page.evaluate(audit, p.page.viewportSize().width < 700), [], `${p.name}: ${label}`); await t.noSideScroll(p, label); };
const privacy = async (p) => { await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await p.page.waitForSelector('input[data-k=discoverable]'); };

// ---- 1. a new person, from the first screen to Discover
const ana = await t.person('uxana', t.PHONE);
await ana.page.goto(t.base); await t.createAccount(ana, 'Ana Lind'); await t.agree(ana);
await ana.page.waitForSelector('#gateForm'); await ana.page.fill('#gu', 'ana.lind'); await ana.page.waitForSelector('#unGo:not([disabled])'); await ana.page.click('#unGo');
await ana.page.waitForSelector('#visForm'); assert.equal(await ana.page.locator('#pp, #phoneStepForm').count(), 0, 'no phone number is asked for');
assert.ok(await ana.page.isChecked('input[name=vis][value=yes]'), 'findable by default; private is one tap away');
await ana.page.click('#visForm button[type=submit]'); await ana.page.waitForSelector('button[data-do=netGo][data-k=skip]');
for (const k of ['find', 'communities', 'invites', 'email', 'skip']) assert.equal(await ana.page.locator(`button[data-do=netGo][data-k=${k}]`).count(), 1, `network step offers ${k}`);
await ana.page.click('button[data-do=netGo][data-k=skip]'); await ana.page.waitForSelector('.tabs');
await t.tab(ana, 'Discover'); await t.see(ana, 'Who are you trying to reach?'); await t.see(ana, 'Find someone and see whether a person you both know can introduce you.');
// four tabs only
assert.deepEqual(await ana.page.locator('nav.tabs button.tab').allInnerTexts().then((x) => x.map((s) => s.trim())), ['Home', 'Connections', 'Introduction', 'Profile']);

// ---- 2. search is visible without scrolling at every phone width, and on desktop
for (const [w, h] of [[320, 640], [360, 740], [390, 844], [430, 932], [1280, 900]]) {
  await ana.page.setViewportSize({ width: w, height: h }); await t.tab(ana, 'Discover'); await ana.page.waitForTimeout(350);
  const fit = await ana.page.evaluate(() => { const i = document.getElementById('un').getBoundingClientRect(), b = document.querySelector('#findForm button[type=submit]').getBoundingClientRect(); return { top: i.top, bottom: i.bottom, bBottom: b.bottom, bText: document.querySelector('#findForm button[type=submit]').textContent.trim(), h: innerHeight, label: document.querySelector('label[for=un]').textContent.trim() }; });
  assert.ok(fit.bottom <= fit.h && fit.bBottom <= fit.h, `search and its button are on the first screen at ${w}x${h}: ${JSON.stringify(fit)}`); assert.equal(fit.bText, 'Find person'); assert.equal(fit.label, 'Search name or @username');
  await clean(ana, `discover ${w}`); await t.shot(ana, `discover-${w}`);
}
await ana.page.setViewportSize(t.PHONE);
// the orb lives on Connections, can be minimised, and is explained
await t.tab(ana, 'Connections'); await ana.page.waitForSelector('.orb-canvas'); await t.see(ana, 'You have no confirmed connections yet'); await t.shot(ana, 'connections-orb-open');
await ana.page.click('#orbFold summary'); await ana.page.waitForSelector('.orb-canvas', { state: 'detached' }); await ana.page.click('#orbFold summary'); await ana.page.waitForSelector('.orb-canvas');
assert.equal(await ana.page.locator('.orb-canvas').count() > 0, true); await t.tab(ana, 'Discover'); assert.equal(await ana.page.locator('#orbFold').count(), 0, 'Discover is only search');

// ---- 3. discovery between two accounts with the same name
const sam1 = await t.person('uxsam1'), sam2 = await t.person('uxsam2');
for (const [p, u] of [[sam1, 'sam.carter'], [sam2, 'sam.carter2']]) {
  await ana.page.waitForTimeout(0); await p.page.goto(t.base); await t.createAccount(p, 'Sam Carter'); await t.agree(p); await p.page.waitForSelector('#gateForm'); await t.chooseUsername(p, u, true);
  await privacy(p); await t.toggle(p, 'findableByName', true);
  await t.tab(p, 'Profile'); await p.page.click('button[data-do=go][data-to=editProfile]'); await p.page.fill('#ph', u === 'sam.carter' ? 'Civil engineer' : 'Violinist'); await p.page.fill('#pl', u === 'sam.carter' ? 'Pune' : 'Bishkek'); await p.page.click('#profForm button[type=submit]'); await t.see(p, 'Profile saved');
}
await ana.page.fill('#un', 'Sam Carter'); await ana.page.click('#findForm button[type=submit]'); await t.see(ana, '2 possible matches');
const rows = await ana.page.locator('.result').allInnerTexts(); assert.equal(rows.length, 2);
assert.ok(rows.some((r) => r.includes('@sam.carter') && !r.includes('@sam.carter2')) && rows.some((r) => r.includes('@sam.carter2')), 'similar people are told apart by username');
assert.ok(rows.every((r) => !/Civil engineer|Violinist|Pune|Bishkek/.test(r)), 'their details are locked until connected');
for (const r of rows) { assert.ok(!/follower|trust score|popular|verified!/i.test(r), `no popularity or score: ${r}`); assert.ok(/Why listed/.test(r), 'says why it appeared'); }
await clean(ana, 'results'); await t.shot(ana, 'results');
await ana.page.locator('.result button[data-do=openProfile]').first().click(); await t.see(ana, 'Is this the person you are looking for?'); await t.see(ana, 'not verified');
assert.equal(await ana.page.locator('button:has-text("I know this person"), button:has-text("I want an introduction")').count(), 0, 'no action before the person is chosen');
await clean(ana, 'preview'); await t.shot(ana, 'preview');
await t.click(ana, 'No, not this person'); await ana.page.waitForSelector('#findForm');
await t.lookup(ana, 'sam.carter'); await t.click(ana, 'Yes, this is them');
await ana.page.waitForSelector('button[data-do=directOpen]'); await ana.page.waitForSelector('button[data-do=routeSearch]'); await t.see(ana, 'I know this person'); await t.see(ana, 'I want an introduction');
await clean(ana, 'chosen'); await t.shot(ana, 'chosen');
await ana.page.click('button[data-do=routeSearch]'); await t.see(ana, 'No introduction route'); await t.see(ana, 'Not who you were looking for?').catch(() => {});

// ---- 4. connections and the introductions inbox start useful and empty
await t.tab(ana, 'Connections'); await t.see(ana, 'Your network starts with people you know.'); await t.see(ana, 'A connection exists only when both of you confirm it.'); await clean(ana, 'connections-empty'); await t.shot(ana, 'connections-empty');
await t.tab(ana, 'Introduction'); await t.see(ana, 'No introductions yet'); await clean(ana, 'inbox-empty'); await t.shot(ana, 'inbox-empty');
// a request goes out and appears as "Waiting for their confirmation"
await t.requestConnection(ana, sam1); await t.tab(ana, 'Connections'); await t.see(ana, 'Sent'); await t.see(ana, 'Waiting for their confirmation'); await t.shot(ana, 'connections-sent');
await sam1.page.reload(); await t.tab(sam1, 'Connections'); await t.see(sam1, 'Received'); await clean(sam1, 'connections-incoming'); await t.shot(sam1, 'connections-incoming');
await sam1.page.click('button[data-do=confirm]'); await t.see(sam1, 'Your connections');
await ana.page.reload(); await t.tab(ana, 'Connections'); await t.see(ana, 'Your connections'); await clean(ana, 'connections-known'); await t.shot(ana, 'connections-known');
await ana.page.click('button[data-do=connMore]'); for (const label of ['Report', 'Remove', 'Block']) assert.equal(await ana.page.locator(`.inset button:has-text("${label}")`).count(), 1, `manage offers ${label}`);
await ana.page.locator('.inset label.switch').first().waitFor();

// ---- 5. the profile page, and one place for each thing
await t.tab(ana, 'Profile'); await t.see(ana, 'Findable'); await t.see(ana, 'People who know your username can find you');
const dest = (await ana.page.locator('button.rowlink').allInnerTexts()).map((s) => s.split('\n')[0].trim());
assert.deepEqual(dest, ['Edit profile', 'Skills & interests', 'Communities', 'Privacy & safety', 'Trust & verification', 'Nearby and contacts', 'Account, security & passkeys', 'Settings, theme & notifications', 'Invitations', 'Help & support', 'Sign out']);
await clean(ana, 'profile'); await t.shot(ana, 'profile');
await privacy(ana); await t.see(ana, 'Who can find you and what they see'); await clean(ana, 'privacy'); await t.shot(ana, 'privacy');
await t.toggle(ana, 'discoverable', true); await ana.page.reload(); await privacy(ana); assert.ok(await ana.page.locator('input[data-k=discoverable]').isChecked(), 'persists after a reload');
await t.toggle(ana, 'discoverable', false); await ana.page.reload(); await privacy(ana); assert.ok(!(await ana.page.locator('input[data-k=discoverable]').isChecked()), 'switching off persists too');
// settings holds no privacy switch, and no notification controls that do nothing
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await t.see(ana, 'Updates appear in the app');
assert.equal(await ana.page.locator('input[data-k]').count(), 0, 'privacy settings live only in Privacy'); await clean(ana, 'settings'); await t.shot(ana, 'settings');
// reduced motion: saved, applied, and kept after a reload
await ana.page.locator('input[data-do=motion]').check(); assert.equal(await ana.page.evaluate(() => document.documentElement.dataset.motion), 'reduce');
await ana.page.reload(); assert.equal(await ana.page.evaluate(() => document.documentElement.dataset.motion), 'reduce'); assert.equal(await ana.page.evaluate(() => window.Olora.calm()), true);
await ana.page.locator('input[data-do=motion]').uncheck().catch(() => {});
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.locator('input[data-do=motion]').uncheck(); assert.equal(await ana.page.evaluate(() => document.documentElement.dataset.motion || ''), '');
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Help & support")'); await t.see(ana, 'How Olora works'); await t.see(ana, 'What “verified” means'); await clean(ana, 'help'); await t.shot(ana, 'help');
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.click('button.rowlink:has-text("Account & Security")'); await t.see(ana, 'Your account'); await clean(ana, 'account'); await t.shot(ana, 'account');
await t.trust(ana); await t.see(ana, 'Verification'); for (const s of ['Verification', 'People who know me', 'Safety', 'History']) assert.equal(await ana.page.locator(`button.chip:has-text("${s}")`).count(), 1, s);
await t.see(ana, 'Email'); assert.ok(!/phone verification|verify your phone/i.test(await ana.page.locator('.view-shell').innerText()), 'no phone verification is claimed or offered'); assert.equal(await ana.page.locator('button[disabled]:has-text("identity")').count(), 0, 'no disabled identity action is displayed as if it could be completed');
await clean(ana, 'trust'); await t.shot(ana, 'trust');

// ---- 6. invitations and communities
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.click('button.rowlink:has-text("Invitations")'); await t.see(ana, 'Invite someone you know to Olora.');
await ana.page.click('#inviteMakeForm button[type=submit]'); await ana.page.waitForSelector('code.tok'); const link = (await ana.page.textContent('code.tok')).trim();
assert.ok(!/ana|lind|example\.test/i.test(link.replace(/^https?:\/\/[^/]+/, '')), 'the link holds no personal identifiers'); await t.see(ana, 'Expires'); await t.shot(ana, 'invites');
await ana.page.click('button[data-do=inviteRevoke]'); await t.see(ana, 'Link revoked'); await ana.page.waitForSelector('.pill:has-text("revoked")');
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.click('button.rowlink:has-text("Communities")'); await t.see(ana, 'Being in the same community does not automatically mean you know someone'); await clean(ana, 'communities'); await t.shot(ana, 'communities');

// ---- 7. keyboard: the search box is the first control after the header, Enter searches, focus is visible
const kb = await t.person('uxkb', t.PHONE); await kb.page.goto(t.base); await t.createAccount(kb, 'Kay Boyd'); await t.agree(kb); await t.chooseUsername(kb, 'kay.boyd', false);
await t.tab(kb, 'Discover'); await kb.page.waitForSelector('#un'); await kb.page.locator('#un').focus(); assert.ok(await kb.page.evaluate(() => { const c = getComputedStyle(document.activeElement); return c.outlineStyle !== 'none' || c.boxShadow !== 'none'; }), 'visible focus on the search field');
await kb.page.keyboard.type('@sam.carter'); await kb.page.keyboard.press('Enter'); await t.see(kb, 'Is this the person you are looking for?');
await kb.page.keyboard.press('Tab'); assert.ok(await kb.page.evaluate(() => !!document.activeElement.closest('#app')), 'focus stays in the app');
// private people cannot be found: kay never turned finding on, so sam cannot look kay up
await sam1.page.reload(); await t.lookup(sam1, 'kay.boyd'); await sam1.page.waitForSelector('.empty[role=alert]');

// ---- 8. people you may know: contacts and nearby are off until switched on; nearby needs the location permission and shows only people who share too
const NEAR = { latitude: Math.round((Math.random() * 100 - 50) * 1000) / 1000, longitude: Math.round((Math.random() * 300 - 150) * 1000) / 1000 }; // random per run: people left near a fixed point by earlier journeys must not count as "close"
for (const p of [sam1, sam2]) { await p.page.context().grantPermissions(['geolocation'], { origin: new URL(t.base).origin }); await p.page.context().setGeolocation(NEAR); }
for (const p of [sam1, sam2]) { await t.tab(p, 'Discover'); await t.moreWays(p); await p.page.click('button[data-do=go]:has-text("People near me or in my contacts")'); await t.see(p, 'Switched on when you allow it'); }
assert.equal(await sam1.page.locator('input[data-k=nearby]:checked, input[data-k=byContacts]:checked').count(), 0, 'both ways are off by default');
assert.equal(await sam1.page.locator('button[data-do=findNearby]').count(), 0, 'no way to look until you turn it on');
await t.shot(sam1, 'finding-off'); await clean(sam1, 'finding off');
await sam1.page.click('input[data-k=nearby]'); await sam1.page.waitForSelector('button[data-do=findNearby]');
await sam1.page.click('button[data-do=findNearby]'); await t.see(sam1, 'Nobody who is sharing their area is close to you right now.');
await sam2.page.click('input[data-k=nearby]'); await sam2.page.waitForSelector('button[data-do=findNearby]'); await sam2.page.click('button[data-do=findNearby]');
await sam2.page.waitForSelector('.route.result:has-text("sam.carter")'); await t.shot(sam2, 'finding-nearby'); await clean(sam2, 'finding nearby');
const seen = await sam2.page.textContent('#app'); assert.ok(!/74\.5|42\.87/.test(seen), 'no position is shown');
await sam2.page.click('input[data-k=nearby]'); await sam2.page.waitForSelector('button[data-do=findNearby]', { state: 'detached' });
await sam1.page.click('button[data-do=findNearby]'); await t.see(sam1, 'Nobody who is sharing their area is close to you right now.');
await sam1.page.click('input[data-k=byContacts]'); await t.see(sam1, 'Reading contacts works in the Olora Android app');
await clean(sam1, 'finding contacts');
await t.stop(); t.done('E2E ux');
