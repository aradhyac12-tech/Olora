// Shared helpers for the browser journeys. Everything is driven through the real UI.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
export let [, , , base, shots] = process.argv; export const setBase = (b) => { base = b; }; let mailBase = null; export const setMailBase = (b) => { mailBase = b; }; mkdirSync(shots, { recursive: true });
export const PASSWORD = 'correct horse battery';
export const PHONE = { width: 390, height: 844 }, DESKTOP = { width: 1280, height: 900 };
export const errors = [];
let browser;
// Failure diagnostics: when a journey dies, say which page, where, what the console and the network said, and keep a screenshot (nothing is retried or hidden).
const watched = [];
async function diagnose(err) {
  if (diagnose.done) return; diagnose.done = true;
  console.error('\n=== E2E FAILURE DIAGNOSTICS ===');
  console.error('journey:', process.argv[1].split('/').pop(), '\noperation:', String(err && err.message || err).split('\n').slice(0, 3).join(' | '));
  for (const w of watched) {
    let url = '(closed)'; try { url = w.page.url(); } catch { /* page gone */ }
    console.error(`person ${w.name}: url=${url}\n  console errors: ${JSON.stringify(w.consoleErrors.slice(-5))}\n  failed requests (status>=400): ${JSON.stringify(w.failed.slice(-8))}\n  slowest api calls ms: ${JSON.stringify(w.slow.sort((a, b) => b.ms - a.ms).slice(0, 3))}`);
    try { await w.page.screenshot({ path: `${shots}/zz-failure-${w.name}.png`, fullPage: true }); console.error(`  screenshot: ${shots}/zz-failure-${w.name}.png`); } catch { /* cannot capture */ }
  }
}
process.on('uncaughtException', async (e) => { await diagnose(e); console.error(e); process.exit(1); });
process.on('unhandledRejection', async (e) => { await diagnose(e); console.error(e); process.exit(1); });
export async function start(args = []) { browser = await chromium.launch({ ...(process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {}), ...(args.length ? { args } : {}) }); } // CI uses Playwright's own browser; E2E_CHROMIUM_PATH is only for sandboxes whose preinstalled build differs
export async function stop() { await browser.close(); }
export async function person(name, viewport = PHONE, options = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, ...options });
  await ctx.addInitScript(() => { window.__OLORA_PROBE = true; }); // lets the orb publish what it draws (off in normal use)
  const page = await ctx.newPage(); page.setDefaultTimeout(15_000);
  // The window load event can come before the ordered loader has finished, so navigation helpers wait for the application itself (unless the test names its own waitUntil).
  const appReady = () => page.waitForFunction(() => !window.__oloraLoader || window.__oloraReady === true); // pages without the loader (terms, privacy) are ready at once
  for (const m of ['goto', 'reload']) { const orig = page[m].bind(page); page[m] = async (...a) => { const r = await orig(...a); if (!(a[m === 'goto' ? 1 : 0] || {}).waitUntil) await appReady(); return r; }; }
  const w = { name, page, consoleErrors: [], failed: [], slow: [] }; watched.push(w); const t0 = new Map();
  page.on('console', (m) => { if (m.type() === 'error') w.consoleErrors.push(m.text().slice(0, 200)); });
  page.on('request', (r) => t0.set(r, Date.now()));
  page.on('requestfailed', (r) => w.failed.push({ url: r.url().slice(0, 120), failure: r.failure()?.errorText }));
  page.on('response', (r) => { if (r.status() >= 400) w.failed.push({ status: r.status(), url: r.url().slice(0, 120) }); if (r.url().includes('/v1/') && t0.has(r.request())) w.slow.push({ ms: Date.now() - t0.get(r.request()), url: r.url().slice(0, 80) }); });
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  // Chromium logs every non-2xx response as a console error; those are asserted through the UI instead. Anything else (script errors, CSP) fails.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  page.on('response', async (r) => { if (r.status() >= 500) errors.push(`${name}: HTTP ${r.status()} ${r.url()}`); if (process.env.E2E_DEBUG && r.url().includes('/v1/') && r.status() >= 400) console.log(name, r.status(), r.url(), await r.text().catch(() => '')); });
  page.on('dialog', (d) => { errors.push(`${name}: a system pop-up appeared: ${d.message()}`); void d.dismiss(); }); // the app asks in its own sheet
  return { ctx, page, name, email: `${name}@example.test` };
}
export const shot = (p, n) => p.page.screenshot({ path: `${shots}/${p.name}-${n}.png`, fullPage: true });
export const see = (p, text) => p.page.waitForSelector(`:text("${text}") >> visible=true`).catch(async (e) => { await p.page.screenshot({ path: `${shots}/zz-fail.png`, fullPage: true }); throw e; }); // the screen or its toast
// "Yes, this is them" no longer exists: the person card goes straight to Connect.
export const click = (p, label) => label === 'Yes, this is them' ? p.page.waitForSelector('button[data-do=directOpen], button[data-do=routeSearch], .profile-card') : p.page.click(`button:has-text("${label}")`);
/** Answer "yes" on the confirmation sheet. */
export const yes = (p) => p.page.click('dialog.sheet button[data-sheet=yes]');
// Finding people is a section of Connections now: 'Discover' keeps meaning that screen, reached the way a person reaches it (Connections, then Find people).
export const tab = async (p, label) => {
  if (label === 'Discover') { await p.page.click('button.tab:has-text("Connections")'); await p.page.click('.connnav button:has-text("Find people")'); return; }
  await p.page.click(`button.tab:has-text("${label}")`);
};
const HELP = ['Report', 'Decisions', 'History', 'Help'];
/** Verification is one list; reports, decisions and history sit behind its last line. The older section names still mean the screen that holds them. */
export async function chip(p, label) {
  if (!['Verification', 'Contact', 'Identity', 'Overview', 'Privacy', ...HELP].includes(label)) return p.page.click(`button.chip:has-text("${label}")`);
  if (label === 'Privacy') { await p.page.click('button.tab:has-text("Profile")'); await p.page.click('button.rowlink:has-text("Privacy")'); return; }
  const inHelp = await p.page.locator('button.back[data-do=trustSection]').count();
  if (HELP.includes(label)) { if (!inHelp) await p.page.click('button.rowlink[data-do=trustSection][data-k=help]'); return; }
  if (inHelp) await p.page.click('button.back[data-do=trustSection]');
  const row = { Contact: 'email', Identity: 'identity' }[label]; await p.page.waitForSelector('.v-list');
  if (row && await p.page.locator(`button.v-head[data-k=${row}][aria-expanded=false]`).count()) await p.page.click(`button.v-head[data-k=${row}]`);
}
/** The sign-up form, then the code from the email (which submits itself once all six digits are in). */
export async function createAccount(p, display) {
  await p.page.click('#swap'); await p.page.fill('#dn', display); await p.page.fill('#em', p.email); await p.page.fill('#pw', PASSWORD); await p.page.click('#authForm button[type=submit]');
  await p.page.waitForSelector('#codeForm'); await p.page.fill('#otpc', await mailCode(p, p.email)); await p.page.waitForSelector('#consentForm');
}
export async function signUpForm(p, display) {
  await createAccount(p, display);
  await agree(p);
  await p.page.waitForSelector('#gateForm'); // a username is required before anything else
}
/** The terms and 18+ screen: the button unlocks only when both boxes are ticked. */
export async function agree(p) {
  await p.page.waitForSelector('#consentForm'); await p.page.waitForSelector('#consentGo[disabled]');
  await p.page.check('#c18'); await p.page.waitForSelector('#consentGo[disabled]'); await p.page.check('#cterms'); await p.page.click('#consentGo');
}
/** Profile step, then who may find you (most journeys need to be findable), then the network step, which is skipped. */
export async function chooseUsername(p, uname, find = true) {
  await p.page.fill('#gu', uname); await p.page.waitForSelector('#unGo:not([disabled])'); await p.page.click('#unGo'); p.username = uname; await finishSetup(p, find);
}
/** The phone app asks for Nearby (and offers contacts and notifications) once per account, right after sign-in. Browser journeys never see it; journeys that pretend to be the phone app pass it here. */
// each journey (its own process) stands somewhere of its own, so people left behind by an earlier journey are never "close"
const HERE = { latitude: Math.round((Math.random() * 100 - 50) * 1000) / 1000, longitude: Math.round((Math.random() * 300 - 150) * 1000) / 1000 };
export async function passAccess(p) {
  if (!(await p.page.locator('[data-step=access]').count())) return;
  // a journey may already have pressed Continue: wait until the step is either gone or ready again before pressing it
  await p.page.waitForSelector('[data-step=access] [data-do=accessAllow]:not([disabled]), #aboutForm');
  if (!(await p.page.locator('[data-step=access]').count())) return;
  await p.ctx.grantPermissions(['geolocation'], { origin: new URL(base).origin }); await p.ctx.setGeolocation(HERE);
  await p.page.click('[data-do=accessAllow]'); await p.page.waitForSelector('[data-step=access]', { state: 'detached' });
}
export async function finishSetup(p, find = true) {
  // New members are findable by default and there is no visibility question any more. `find = false` hides the account afterwards, from Privacy, through the same API the app uses.
  await p.page.waitForSelector('#aboutForm, [data-step=access]'); await passAccess(p); await p.page.waitForSelector('#aboutForm');
  await p.page.click('button[data-do=aboutSkip]'); await p.page.waitForSelector('.tabs');
}
export async function register(p, display, uname) { await p.page.goto(base); await signUpForm(p, display); await chooseUsername(p, uname); }
/** Records every vibration the page asks for, so a journey can check what would be felt and when. */
export const feel = (p) => p.ctx.addInitScript(() => { window.__felt = []; Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value(v) { window.__felt.push({ v: JSON.stringify(v), at: performance.now() }); return true; } }); });
export const felt = (p) => p.page.evaluate(() => window.__felt.map((x) => x.v));
export const forget = (p) => p.page.evaluate(() => { window.__felt.length = 0; });
export async function trust(p, section) { await tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Verification")'); if (section) await chip(p, section); }
export const mailCode = async (p, to) => { const r = await p.page.request.get(`${mailBase ?? base}/__test/mail?to=${encodeURIComponent(to)}`); assert.equal(r.status(), 200, `mail to ${to}`); return (await r.json()).code; };
/** New accounts arrive confirmed by their sign-up code; older ones confirm in the Trust Center. */
export async function confirmEmail(p) {
  await trust(p, 'Contact'); await p.page.waitForSelector('.v-row.ok[data-v=email], button:has-text("Email me a code")');
  if (await p.page.locator('.v-row.ok[data-v=email]').count()) return;
  await click(p, 'Email me a code'); await p.page.waitForSelector('#otpForm');
  await p.page.fill('#otp', await mailCode(p, p.email)); await p.page.click('#otpForm button[type=submit]'); await p.page.waitForSelector('.v-row.ok[data-v=email]');
}
export async function toggle(p, key, on) {
  const box = p.page.locator(`input[data-k="${key}"]`).first();
  if ((await box.isChecked()) === on) return;
  await box.click(); await p.page.waitForSelector(`input[data-k="${key}"]:not([disabled])${on ? ':checked' : ':not(:checked)'}`); await see(p, 'Saved');
}
/** Exact-username lookup, up to the "is this the person" question. */
export async function lookup(p, uname) { await tab(p, 'Discover'); await p.page.fill('#un', `@${uname}`); await p.page.click('#findForm button[type=submit]'); }
/** The direct request form: shown at once when there is no introduction route, otherwise behind one button. */
export async function openDirect(p) {
  await p.page.waitForSelector('#requestForm, button[data-do=directOpen]'); if (!(await p.page.locator('#requestForm').count())) await p.page.click('button[data-do=directOpen]');
  await p.page.waitForSelector('#requestForm');
}
export async function requestConnection(from, to) {
  await lookup(from, to.username); await click(from, 'Yes, this is them'); await openDirect(from);
  await from.page.selectOption('#rt', 'colleague'); await from.page.click('#requestForm button[type=submit]'); await see(from, 'pending request');
}
export async function noSideScroll(p, label) {
  await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 250))))); // let entry animations and late data settle
  const [w, v] = await p.page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  const wide = w > v ? await p.page.evaluate(() => [...document.querySelectorAll('#app *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(-4).map((e) => `${e.tagName}.${e.className}`)) : [];
  assert.ok(w <= v, `${p.name}: horizontal scroll on ${label} (${w} > ${v}) ${wide.join(' | ')}`);
}
export function done(name) { assert.deepEqual(errors, [], 'no page errors, console errors or server errors'); console.log(`${name} PASSED`); }

/** Opens "More ways to connect" (a screen under Connections, not a fold). */
export async function moreWays(p) { if (!(await p.page.$('#findForm'))) await p.page.click('.connnav button:has-text("Find people")'); await p.page.click('button.rowlink[data-to=more]'); }

/** Onboarding "people can find me" turns on discoverable (look-up by username). Being listed or found by NAME is a separate, opt-in setting (findable_by_name defaults to false), so journeys that need to appear in the directory switch it on here. */
export async function listable(p) {
  await tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")');
}
