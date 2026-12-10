// Browser e2e: getting started — welcome and terms, profile, who may find you (private by default), first look at the network — and the optional phone number.
// Usage: node onboard.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const clean = async (p, label) => { await p.page.waitForTimeout(700); assert.deepEqual(await p.page.evaluate(audit, p.page.viewportSize().width < 700), [], `${p.name}: ${label}`); await t.noSideScroll(p, label); };
const stepName = (p) => p.page.getAttribute('.flow', 'data-step');
/** Notes every screen that appears, so that a flash of placeholders between two steps cannot go unseen. */
const watch = (p) => p.page.evaluate(() => {
  window.__seen = []; window.__moves = 0;
  const note = () => { const f = document.querySelector('#app .flow'); const x = f ? f.dataset.step : document.querySelector('#app [class*="sk"]') ? 'skeleton' : document.querySelector('.tabs') ? 'app' : 'other'; if (window.__seen.at(-1) !== x) window.__seen.push(x); if (document.querySelector('.flow-ghost')) window.__moves++; };
  new MutationObserver(note).observe(document.getElementById('app'), { childList: true, subtree: true }); note();
});

const ada = await t.person('onboardada', { ...t.PHONE }, { timezoneId: 'Asia/Kolkata' });
await ada.page.emulateMedia({ reducedMotion: 'no-preference' });
await ada.page.goto(t.base); await ada.page.waitForSelector('#authForm'); await watch(ada);
await t.createAccount(ada, 'Ada Roy');
assert.equal(await stepName(ada), 'terms'); await t.see(ada, 'Step 1 of 5'); await t.see(ada, 'Meet the right people through trusted connections.');
await clean(ada, 'step 1'); await t.shot(ada, '1-welcome');
await t.agree(ada);
await ada.page.waitForSelector('#gateForm'); await t.see(ada, 'Step 2 of 5');
assert.equal(await ada.page.evaluate(() => document.activeElement.tagName), 'H1'); // the heading, not a text box, has focus
assert.equal(await ada.page.inputValue('#gn'), 'Ada Roy');
await ada.page.waitForSelector('.flow-ghost', { state: 'detached' }); await clean(ada, 'step 2'); await t.shot(ada, '2-profile');
await ada.page.fill('#gu', 'ada.roy'); await ada.page.click('#unGo:not([disabled])');
await ada.page.waitForSelector('#visForm'); await t.see(ada, 'Step 3 of 5'); await t.see(ada, 'Would you like people to find you on Olora?');
await ada.page.waitForSelector('.flow-ghost', { state: 'detached' });
// "yes, people can find me" is chosen until the person says otherwise
assert.ok(await ada.page.isChecked('input[name=vis][value=yes]')); assert.ok(!(await ada.page.isChecked('input[name=vis][value=no]')));
await clean(ada, 'step 3'); await t.shot(ada, '3-visibility');
// a refresh part-way resumes here, not at the start and not inside the app
await ada.page.reload(); await ada.page.waitForSelector('#visForm'); assert.equal(await ada.page.locator('.tabs').count(), 0); await watch(ada);
// back returns to the profile, and forward again keeps what was typed
await ada.page.click('button[data-do=stepBack]'); await ada.page.waitForSelector('#gateForm'); assert.equal(await ada.page.inputValue('#gu'), 'ada.roy');
await ada.page.click('#unGo:not([disabled])'); await ada.page.waitForSelector('#visForm');
await ada.page.click('#visForm button[type=submit]'); await ada.page.waitForSelector('#aboutForm'); await ada.page.click('button[data-do=aboutSkip]'); await ada.page.waitForSelector('button[data-do=netGo][data-k=skip]'); await t.see(ada, 'Step 5 of 5');
const seen = await ada.page.evaluate(() => window.__seen);
assert.deepEqual(seen.filter((x) => x === 'skeleton' || x === 'app'), [], `no placeholders or app between steps: ${seen}`);
assert.ok(await ada.page.evaluate(() => window.__moves) > 0, 'the previous step slides out');
await clean(ada, 'step 4'); await t.shot(ada, '4-network');
await ada.page.click('button[data-do=netGo][data-k=skip]'); await ada.page.waitForSelector('.tabs'); await ada.page.waitForSelector('#abTitle', { timeout: 8000 }); // skipped the about step: Home asks again, quietly
await ada.page.click('button[data-do=tab][data-k=introductions]'); await ada.page.click('button[data-do=introStart]'); await ada.page.waitForSelector('#findForm'); assert.equal(await ada.page.locator('h1[data-heading]').first().innerText(), 'Start an introduction', 'people are found inside Introduction'); assert.equal(await ada.page.locator('button[data-do=tab][data-k=introductions][aria-current]').count() + await ada.page.locator('.tabs [aria-current=page]').count() > 0, true); await ada.page.click('button[data-do=introCancel]'); await ada.page.waitForSelector('button[data-do=introStart]'); await ada.page.click('button[data-do=tab][data-k=home]');
// no phone number was asked for; the account is findable, as chosen
await t.see(ada, 'Your network starts with people you know'); await t.tab(ada, 'Discover'); await t.see(ada, 'Find people');
await t.tab(ada, 'Profile'); await t.see(ada, 'Findable'); await t.see(ada, 'People who know your username can find you');
await ada.page.reload(); await ada.page.waitForSelector('.tabs');

// the number is optional, can be added, and removed again
await t.tab(ada, 'Profile'); await ada.page.click('button.rowlink:has-text("Settings")'); await ada.page.click('button.rowlink:has-text("Account & Security")'); await ada.page.waitForSelector('#phoneForm'); await t.see(ada, 'Contact number (optional)');
const pp = ada.page.locator('#pp'), hint = () => ada.page.locator('#ppHint').innerText(), pressed = () => ada.page.getAttribute('.cc button[aria-pressed=true]', 'data-k');
assert.equal(await pressed(), 'IN');
await pp.pressSequentially('98765'); assert.match(await hint(), /5 more digits/);
await pp.pressSequentially('43210'); assert.equal(await pp.inputValue(), '98765 43210'); assert.match(await hint(), /\+91 98765 43210 looks right/);
await pp.fill('12345 67890'); assert.match(await hint(), /start with 6, 7, 8 or 9/);
await pp.fill('+1 415 555 0132'); assert.match(await hint(), /Only Indian \(\+91\) and Kyrgyz \(\+996\)/);
await pp.fill(''); await pp.pressSequentially('+996 555 12 34 56'); assert.equal(await pressed(), 'KG'); assert.equal(await pp.inputValue(), '555 123 456');
for (const [w, scheme] of [[320, 'light'], [320, 'dark'], [390, 'dark'], [1280, 'light']]) { await ada.page.setViewportSize({ width: w, height: 760 }); await ada.page.emulateMedia({ colorScheme: scheme }); await clean(ada, `account ${w} ${scheme}`); await t.shot(ada, `5-account-${w}-${scheme}`); }
await ada.page.setViewportSize(t.PHONE); await ada.page.emulateMedia({ colorScheme: 'light' });
await ada.page.route('**/v1/contact/phone', (r) => r.request().method() === 'PUT' ? r.abort() : r.continue());
await ada.page.click('#phoneForm button[type=submit]'); await t.see(ada, 'Cannot reach the server.'); assert.equal(await pp.inputValue(), '555 123 456');
await ada.page.unroute('**/v1/contact/phone');
await ada.page.click('#phoneForm button[type=submit]'); await t.see(ada, 'Number saved');
// the saved number can be confirmed with a texted code; a wrong code is refused, the right one confirms
await t.see(ada, 'Confirm this number'); await ada.page.click('button:has-text("Text me a code")'); await ada.page.waitForSelector('#phoneCodeForm');
const sms = await t.mailCode(ada, '+996555123456'), wrongSms = sms === '000000' ? '111111' : '000000';
await ada.page.fill('#pc', wrongSms); await ada.page.click('#phoneCodeForm button[type=submit]'); await t.see(ada, 'That code is not right');
await ada.page.fill('#pc', sms); await ada.page.click('#phoneCodeForm button[type=submit]'); await t.see(ada, 'Number confirmed'); await t.shot(ada, '6-number-confirmed');
await ada.page.click('button[data-do=rmPhone]'); await t.yes(ada); await t.see(ada, 'Number removed'); assert.equal(await ada.page.locator('button[data-do=rmPhone]').count(), 0);

// an account that already has a username (made before this flow) goes straight in; reduced motion means nothing slides
const bek = await t.person('onboardbek', { ...t.PHONE }, { timezoneId: 'Asia/Bishkek' });
await bek.page.emulateMedia({ reducedMotion: 'reduce' });
await bek.page.goto(t.base); await t.signUpForm(bek, 'Bek Asanov'); await watch(bek);
await bek.page.fill('#gu', 'bek.asanov'); await bek.page.click('#unGo:not([disabled])'); await bek.page.waitForSelector('#visForm');
assert.equal(await bek.page.evaluate(() => window.__moves), 0);
await bek.page.check('input[name=vis][value=yes]'); await bek.page.click('#visForm button[type=submit]'); await bek.page.waitForSelector('#aboutForm'); await bek.page.click('button[data-do=aboutSkip]'); await bek.page.click('button[data-do=netGo][data-k=find]'); await bek.page.waitForSelector('.tabs');
await t.tab(bek, 'Profile'); await t.see(bek, 'Findable');
await t.stop();
t.done('E2E onboard');
