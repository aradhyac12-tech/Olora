// Browser e2e: Slice 5.3 journeys. Registration → verification → discovery → off-network introduction → invitations → Trust Center →
// moderation and appeals → communities → analytics, on phone and desktop sizes, plus keyboard use.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
const grant = (email, role) => execFileSync('node', ['scripts/grant-role.mjs', 'grant', email, role], { stdio: 'pipe', env: process.env });
const step = (s) => console.log('  -', s);

await t.start();
const arjun = await t.person('arjun'), priya = await t.person('priya'), rahul = await t.person('rahul'), admin = await t.person('admin', t.DESKTOP), second = await t.person('second', t.DESKTOP), mallory = await t.person('mallory');

step('registration, onboarding and contact verification');
await t.register(arjun, 'Arjun Mehta', 'arjun.m'); await t.tab(arjun, 'Discover'); await t.see(arjun, 'Getting started'); await t.shot(arjun, '01-onboarding');
assert.equal((await arjun.page.request.get(`${t.base}/__test/unconfirm?email=${encodeURIComponent(arjun.email)}`)).status(), 204); await arjun.page.reload(); await arjun.page.waitForSelector('.tabs'); // as an older account would be
await t.tab(arjun, 'Discover'); await arjun.page.fill('#un', 'Rahul Sharma'); await arjun.page.click('#findForm button[type=submit]'); await t.see(arjun, 'Confirm your email first'); // gated, with a way forward
await t.click(arjun, 'Confirm my email'); await arjun.page.waitForSelector('button:has-text("Email me a code")');
await t.click(arjun, 'Email me a code'); await arjun.page.waitForSelector('#otpForm');
await arjun.page.fill('#otp', '000000'); await arjun.page.click('#otpForm button[type=submit]'); await t.see(arjun, 'That code is wrong');
await arjun.page.fill('#otp', await t.mailCode(arjun, arjun.email)); await arjun.page.click('#otpForm button[type=submit]'); await arjun.page.waitForSelector('.pill.ok:has-text("Confirmed")');
await t.shot(arjun, '02-contact');
await t.register(priya, 'Priya Nair', 'priya.n'); await t.confirmEmail(priya);
await t.trust(priya, 'Privacy'); await t.toggle(priya, 'acceptsIntroductions', true);
await t.requestConnection(arjun, priya);
await t.tab(priya, 'Connections'); await priya.page.click('button[data-do=confirm]'); await priya.page.waitForSelector('.pill.ok:has-text("Connected")');

step('search with no result, off-network request');
await t.tab(arjun, 'Discover'); await arjun.page.fill('#un', 'Rahul Sharma'); await arjun.page.click('#findForm button[type=submit]'); await t.see(arjun, 'No one found');
await t.click(arjun, 'Request an introduction to someone outside Olora'); await t.see(arjun, 'Step 1 of 4');
const next = async () => { await arjun.page.click('#offStepForm button[type=submit]'); };
await arjun.page.selectOption('#ofC', { index: 1 }); await next(); await t.see(arjun, 'Step 2 of 4');
await arjun.page.fill('#ofN', 'Rahul Sharma'); await arjun.page.fill('#ofX', 'rahul@private.test'); await next(); await t.see(arjun, 'Step 3 of 4');
await arjun.page.fill('#ofM', 'I would like to ask about solar inverters.'); await next(); await arjun.page.waitForSelector('#offnetForm'); await t.see(arjun, 'The connector decides whether to help, then'); await t.shot(arjun, '03a-offnet-summary');
await arjun.page.click('#offnetForm button[type=submit]'); await t.see(arjun, 'Email addresses and phone numbers are not allowed');
await arjun.page.click('button[data-do=offStep]'); await arjun.page.click('button[data-do=offStep]'); await arjun.page.waitForSelector('#ofN'); assert.equal(await arjun.page.inputValue('#ofN'), 'Rahul Sharma');
await arjun.page.fill('#ofX', 'Works on solar inverters'); await next(); await next(); await arjun.page.waitForSelector('#offnetForm'); await arjun.page.click('#offnetForm button[type=submit]'); await t.see(arjun, 'Waiting for connection'); await t.shot(arjun, '03-offnet-requested');

step('connector accepts and creates a private link');
await t.tab(priya, 'Introduction'); await t.see(priya, 'Arjun Mehta asks you'); await t.click(priya, 'Accept'); await priya.page.waitForSelector('button:has-text("Invite the person")');
await t.click(priya, 'Invite the person'); await priya.page.waitForSelector('code.tok'); const link = (await priya.page.textContent('code.tok')).trim();
assert.match(link, /#\/join\/[A-Za-z0-9_-]{43}$/); await t.shot(priya, '04-link');

step('invitee opens the link, registers and chooses');
await rahul.page.goto(link); await t.see(rahul, 'Priya Nair invited you'); assert.ok(!rahul.page.url().includes('join'), 'token removed from the address bar');
assert.ok(!(await rahul.page.content()).includes('solar inverters'), 'nothing about the request before sign-up'); await t.shot(rahul, '05-banner');
await t.signUpForm(rahul, 'Rahul Sharma'); await t.chooseUsername(rahul, 'rahul.s');
await rahul.page.waitForSelector('#inviteForm'); await t.see(rahul, 'Arjun Mehta');
assert.equal(await rahul.page.isChecked('#ivKnow'), false, 'nothing pre-agreed'); assert.equal(await rahul.page.isChecked('#ivFind'), false);
await rahul.page.check('#ivKnow'); await rahul.page.check('#ivFind'); await rahul.page.selectOption('#ivType', 'colleague'); await t.shot(rahul, '06-invite');
await rahul.page.click('#inviteForm button[type=submit]'); await t.see(rahul, 'A connection request was sent'); await t.click(rahul, 'Continue');
await t.confirmEmail(rahul); await t.trust(rahul, 'Privacy'); await t.toggle(rahul, 'acceptsIntroductions', true);

step('connection confirmed, introduction runs to an outcome');
await t.tab(priya, 'Connections'); await priya.page.click('button[data-do=confirm]'); await priya.page.waitForFunction(() => document.querySelectorAll('.pill.ok').length >= 2);
await t.tab(arjun, 'Introduction'); await arjun.page.waitForSelector('button:has-text("Continue introduction")'); await t.click(arjun, 'Continue introduction'); await t.see(arjun, 'Introduction started');
await t.tab(priya, 'Introduction'); await priya.page.click('button[data-act=connector_accept]'); await t.see(priya, 'Done');
await t.tab(rahul, 'Introduction'); await rahul.page.click('button[data-act=target_accept]'); await rahul.page.waitForSelector('button[data-do=outcome]');
await rahul.page.click('button[data-do=outcome][data-k=connected]'); await rahul.page.waitForSelector('button[data-k=connected].on');
await t.tab(arjun, 'Introduction'); await arjun.page.waitForSelector('button[data-do=outcome]'); await arjun.page.click('button[data-do=outcome][data-k=connected]'); await arjun.page.waitForSelector('button[data-k=connected].on');
await t.shot(arjun, '07-introduced'); await t.noSideScroll(arjun, 'introductions');

step('personal links: create and revoke');
await t.tab(priya, 'Connections'); await t.click(priya, 'Invite someone you know'); await priya.page.click('#inviteMakeForm button[type=submit]'); await priya.page.waitForSelector('code.tok');
const personal = (await priya.page.textContent('code.tok')).trim(); await t.click(priya, 'Revoke'); await priya.page.waitForSelector('.pill:has-text("revoked")');
const late = await t.person('late'); await late.page.goto(personal); await t.see(late, 'no longer valid'); await t.shot(late, '08-revoked');

step('staff: institution, affiliation, identity check');
await t.register(admin, 'Asha Admin', 'asha.admin'); grant(admin.email, 'admin');
await t.register(second, 'Sana Second', 'sana.second'); grant(second.email, 'admin');
await admin.page.reload(); await t.tab(admin, 'Profile'); await t.click(admin, 'Open tools'); await t.chip(admin, 'Institutions'); await admin.page.waitForSelector('#institutionForm');
await admin.page.fill('#in-n', 'Example University'); await admin.page.fill('#in-d', 'uni.example'); await admin.page.click('#institutionForm button[type=submit]'); await t.see(admin, 'Institution added');
await t.trust(priya, 'Affiliation'); await priya.page.waitForSelector('#affI'); await priya.page.selectOption('#affM', 'institution_email');
await priya.page.fill('#affE', 'priya@uni.example'); await priya.page.click('#affEmailForm button[type=submit]'); await priya.page.waitForSelector('#affCodeForm');
await priya.page.fill('#affC', await t.mailCode(priya, 'priya@uni.example')); await priya.page.click('#affCodeForm button[type=submit]'); await priya.page.waitForSelector('input[data-do=affShow]');
await t.see(priya, 'does not show you are currently a student'); if (!(await priya.page.isChecked('input[data-do=affShow]'))) { await priya.page.click('input[data-do=affShow]'); await t.see(priya, 'Shown'); }
await t.shot(priya, '09-affiliation');
await t.chip(priya, 'Identity'); await t.click(priya, 'Request an identity check'); await t.see(priya, 'Waiting for a reviewer');
await t.chip(admin, 'Identity checks'); await t.click(admin, 'Take this check'); await t.click(admin, 'Record result'); await admin.page.waitForSelector('#ir-m');
for (const k of ['document_viewed_live', 'person_matches_document', 'name_matches_profile']) await admin.page.check(`#ir-${k}`);
await admin.page.fill('#ir-n', 'Priya Nair'); await t.click(admin, 'Save'); await admin.page.waitForSelector('.pill:has-text("Verified")'); await t.shot(admin, '10-identity-review');
await t.chip(priya, 'Overview'); await t.chip(priya, 'Identity'); await priya.page.reload(); await t.trust(priya, 'Identity'); await priya.page.waitForSelector('.pill.ok:has-text("Checked")');
await t.chip(priya, 'Privacy'); await t.toggle(priya, 'showIdentityCheck', true); await t.toggle(priya, 'findableByName', true);

step('profile authenticity shows only consented evidence');
await t.lookup(arjun, 'priya.n'); await t.see(arjun, 'What is known'); const card = await arjun.page.textContent('.profile-card');
assert.ok(card.includes('Example University'), 'affiliation shown'); assert.ok(/identity/i.test(card), 'identity shown'); assert.ok(!card.includes('priya@'), 'no email'); await t.shot(arjun, '11-authenticity');

step('impersonation report, moderation, restriction, appeal');
await t.register(mallory, 'Priya Nair', 'priya.nair.real'); await t.trust(mallory, 'Privacy'); await t.toggle(mallory, 'discoverable', true); await t.toggle(mallory, 'findableByName', true);
await t.lookup(arjun, 'priya.nair.real'); await arjun.page.waitForSelector('.profile-card'); await t.see(arjun, 'uses this name'); await t.click(arjun, 'Report impersonation'); await arjun.page.waitForSelector('#reportForm');
await arjun.page.selectOption('#rpR', 'fake_identity'); await arjun.page.fill('#rpD', 'Copies the name of someone I know.'); await arjun.page.click('#reportForm button[type=submit]'); await t.see(arjun, 'Report received'); await t.shot(arjun, '12-reported');
await t.chip(admin, 'Reports'); await t.click(admin, 'Review'); await admin.page.waitForSelector('#actionForm'); assert.ok(!(await admin.page.textContent('.view-shell')).includes('Arjun'), 'reporter not shown');
await admin.page.fill('#mn', 'Compared with the checked account.'); await admin.page.click('#noteForm button[type=submit]'); await t.see(admin, 'Note saved');
await admin.page.selectOption('#ma', 'restrict_profile'); await admin.page.fill('#mr', 'Profile appears to copy another member.'); await admin.page.click('#actionForm button[type=submit]'); await t.yes(admin); await t.see(admin, 'Decision recorded');
await admin.page.waitForSelector('button:has-text("Lift restriction")'); await t.shot(admin, '13-moderation');
await mallory.page.reload(); await t.trust(mallory, 'Decisions'); await t.see(mallory, 'Profile hidden from others'); assert.ok(!(await mallory.page.content()).includes('Arjun'));
await mallory.page.fill('textarea[id^="ap-"]', 'This is my real name, please check again.'); await t.click(mallory, 'Send appeal'); await t.see(mallory, 'Appeal: open'); await t.shot(mallory, '14-appeal');
await t.click(admin, 'Back'); await t.chip(admin, 'Appeals'); await t.see(admin, 'Appeals about your own decisions');
await second.page.reload(); await t.tab(second, 'Profile'); await t.click(second, 'Open tools'); await t.chip(second, 'Appeals');
await second.page.waitForSelector('select[id^="ad-"]'); await second.page.selectOption('select[id^="ad-"]', 'upheld'); await second.page.fill('textarea[id^="an-"]', 'Checked; restriction removed.'); await t.click(second, 'Decide appeal'); await t.see(second, 'Appeal decided');
await mallory.page.reload(); await t.trust(mallory, 'Decisions'); await t.see(mallory, 'Appeal: upheld');
await t.trust(arjun, 'Report'); await t.see(arjun, 'Your reports');

step('community proposal, approval, joining');
await t.tab(priya, 'Profile'); await t.click(priya, 'Settings'); await t.click(priya, 'Communities'); await t.click(priya, 'Propose a community'); await priya.page.waitForSelector('#commNewForm');
await priya.page.fill('#cnN', 'Solar Makers'); await priya.page.fill('#cnD', 'People building small solar systems.'); await priya.page.selectOption('#cnJ', 'open'); await priya.page.click('#commNewForm button[type=submit]'); await t.see(priya, 'Waiting for Olora staff');
await t.chip(admin, 'Communities'); await admin.page.waitForSelector('form[data-form=commDecisionForm]'); await t.click(admin, 'Save'); await admin.page.waitForSelector('.pill:has-text("Approved")');
await t.tab(arjun, 'Profile'); await t.click(arjun, 'Settings'); await t.click(arjun, 'Communities'); await arjun.page.waitForSelector('form[data-form=joinForm]'); await t.click(arjun, 'Join'); await t.see(arjun, 'You are a member');
assert.equal(await arjun.page.locator('input[data-do=commShow]').isChecked(), false, 'membership private by default'); await t.shot(arjun, '15-community');
await arjun.page.click('input[data-do=commShow]'); await t.see(arjun, 'Membership shown');
await t.tab(priya, 'Profile'); await t.click(priya, 'Settings'); await t.click(priya, 'Communities'); await priya.page.reload(); await t.tab(priya, 'Profile'); await t.click(priya, 'Settings'); await t.click(priya, 'Communities'); await t.click(priya, 'Manage');
await t.click(priya, 'Make admin'); await t.yes(priya); await priya.page.waitForFunction(() => document.querySelectorAll('.route .pill.mute').length === 2); await t.shot(priya, '15-community-manage'); await t.noSideScroll(priya, 'manage community');
await t.click(priya, 'Step down as administrator'); await t.yes(priya); await t.see(priya, 'You are now a member');

step('analytics');
await t.chip(admin, 'Pilot analytics'); await t.see(admin, 'Successful introductions between the correct people'); await t.shot(admin, '16-analytics');

step('keyboard only: open the Trust Center and move through it');
await t.tab(arjun, 'Profile'); const open = arjun.page.locator('button.rowlink:has-text("Trust & verification")'); await open.focus(); await arjun.page.keyboard.press('Enter');
await arjun.page.waitForSelector('h1:text("Trust & verification")'); assert.equal(await arjun.page.evaluate(() => document.activeElement.tagName), 'H1', 'focus moves to the new heading');
// A redraw after late data must not drop focus.
await arjun.page.evaluate(() => window.Olora.render()); assert.equal(await arjun.page.evaluate(() => document.activeElement.tagName), 'H1', 'focus survives a redraw');
await arjun.page.keyboard.press('Tab'); assert.equal((await arjun.page.evaluate(() => document.activeElement.textContent)).trim(), 'Verification');
await arjun.page.keyboard.press('Tab'); await arjun.page.keyboard.press('Enter'); await arjun.page.waitForSelector('button.chip.on:has-text("People who know me")');
assert.equal((await arjun.page.evaluate(() => document.activeElement.textContent)).trim(), 'People who know me', 'focus stays on the chosen section');
const outline = await arjun.page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle); assert.notEqual(outline, 'none', 'visible focus');

step('every screen, phone and desktop: loads, no sideways scroll, controls are labelled');
for (const [who, size] of [[arjun, t.PHONE], [arjun, { width: 320, height: 640 }], [admin, t.DESKTOP], [admin, t.PHONE]]) {
  await who.page.setViewportSize(size); await who.page.reload(); await who.page.waitForSelector('.tabs');
  const check = async (label) => {
    await who.page.waitForFunction(() => !document.querySelector('.view-shell .spin'));
    await t.noSideScroll(who, `${label} @${size.width}`);
    const unlabelled = await who.page.evaluate(() => [...document.querySelectorAll('input,select,textarea')].filter((e) => !e.labels?.length && !e.getAttribute('aria-label') && !e.placeholder).map((e) => e.id || e.outerHTML.slice(0, 60)));
    assert.deepEqual(unlabelled, [], `unlabelled controls on ${label}`);
    assert.equal(await who.page.locator('.view-shell [role=alert]:has-text("Server")').count(), 0, label);
  };
  for (const name of ['Home', 'Discover', 'Connections', 'Introduction', 'Profile']) { await t.tab(who, name); await check(name); }
  await t.trust(who);
  for (const s of ['Verification', 'People who know me', 'Safety', 'History']) { await t.chip(who, s); await check(s); }
  await t.chip(who, 'Privacy'); await who.page.waitForSelector('input[data-k=discoverable]'); await check('Privacy'); await who.page.click('button.back'); await t.trust(who);
  await t.shot(who, `20-trust-${size.width}`);
  for (const open of ['Invitations', 'Communities', 'Help & support', 'Settings', 'Account & Security', 'Privacy']) { await t.tab(who, 'Profile'); if (['Invitations', 'Communities', 'Account & Security'].includes(open)) await t.click(who, 'Settings'); await t.click(who, open); await check(open); }
  if (who === admin) { await t.tab(who, 'Profile'); await t.click(who, 'Open tools'); for (const s of ['Reports', 'Appeals', 'Identity checks', 'Affiliations', 'Institutions', 'Communities', 'Pilot analytics']) { await who.page.click(`nav[aria-label="Tool sections"] button:has-text("${s}")`); await check(s); } await t.shot(who, `21-staff-${size.width}`); }
}

step('a failed load offers retry');
await arjun.page.route('**/v1/trust/history', (r) => r.abort()); await t.trust(arjun, 'History'); await arjun.page.waitForSelector('button:has-text("Try again")');
await arjun.page.unroute('**/v1/trust/history'); await t.click(arjun, 'Try again'); await arjun.page.waitForSelector('.view-shell ul.evidence li');
await t.stop(); t.done('E2E trust');
