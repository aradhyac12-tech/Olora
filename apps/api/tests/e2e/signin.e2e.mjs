// Browser e2e: email codes, forgotten password, passkeys (Chromium's virtual authenticator) and "Sign-in and security",
// through the real UI, app and PostgreSQL. Usage: node signin.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
const mia = await t.person('signinmia'), page = mia.page;
await page.emulateMedia({ reducedMotion: 'no-preference' });
const store = () => page.evaluate(() => JSON.stringify({ ...localStorage }));
const screen = () => page.getAttribute('.auth[data-screen]', 'data-screen');
const signOut = async () => { await t.tab(mia, 'Profile'); await page.click('button.signout'); await page.waitForSelector('#authForm'); };
const security = async () => { await t.tab(mia, 'Profile'); await page.click('button.rowlink:has-text("Settings")'); await page.click('button.rowlink:has-text("Account & Security")'); await page.waitForSelector('text=Sign out everywhere'); };
const settle = () => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getTiming().iterations === Infinity));
const look = async (label) => {
  await settle();
  for (const [w, scheme] of [[320, 'light'], [320, 'dark'], [1280, 'light'], [390, 'light']]) { await page.setViewportSize({ width: w, height: 800 }); await page.emulateMedia({ colorScheme: scheme }); await t.noSideScroll(mia, `${label} ${w}`); await t.shot(mia, `${label}-${w}-${scheme}`); }
};

// ---- sign up with a code
await page.goto(t.base); await page.waitForSelector('button:has-text("Forgot password?")'); assert.equal(await screen(), 'login');
await page.waitForSelector('button.pk-in'); await look('1-signin');
await page.click('#swap'); assert.equal(await screen(), 'register');
await page.fill('#pw', 'short'); assert.equal(await page.getAttribute('#pw', 'type'), 'password');
await page.click('button[data-do=reveal]'); assert.equal(await page.getAttribute('#pw', 'type'), 'text'); await page.click('button[data-do=reveal]');
await page.fill('#dn', 'Mia Das'); await page.fill('#em', mia.email); await page.click('#authForm button[type=submit]'); await t.see(mia, 'at least 10 characters');
await page.fill('#pw', t.PASSWORD); await page.click('button[data-do=reveal]'); assert.ok(!(await store()).includes(t.PASSWORD), 'the password is never saved, even when shown');
await page.click('#authForm button[type=submit]'); await page.waitForSelector('#codeForm'); assert.equal(await screen(), 'code');
assert.equal(await page.evaluate(() => document.activeElement.id), 'otpc');
assert.ok(await page.isDisabled('#resend')); assert.match(await page.innerText('#resend'), /in \d+ s/);
const code = await t.mailCode(mia, mia.email), wrong = code === '000000' ? '111111' : '000000';
await page.keyboard.type('12a3'); assert.equal(await page.inputValue('#otpc'), '123'); assert.deepEqual(await page.$$eval('.otp-boxes span', (b) => b.map((x) => x.textContent)), ['1', '2', '3', '', '', '']);
await look('2-code');
// leaving to read the email, even a reload, comes back to the same step
await page.reload(); await page.waitForSelector('#codeForm');
await page.fill('#otpc', wrong); await t.see(mia, 'That code is wrong or has expired'); assert.equal(await page.inputValue('#otpc'), ''); await t.shot(mia, '3-code-wrong');
// no connection: said plainly, and the code can be sent again
await page.route('**/v1/auth/signup/verify', (r) => r.abort()); await page.fill('#otpc', code); await t.see(mia, 'Cannot reach the server.'); await page.unroute('**/v1/auth/signup/verify');
assert.equal(await page.inputValue('#otpc'), code); await page.click('#codeForm button[type=submit]'); await page.waitForSelector('#consentForm');
assert.ok(!(await store()).includes('olora.authflow'), 'the finished step is forgotten');
await t.agree(mia); await t.chooseUsername(mia, 'mia.das');
await t.confirmEmail(mia); assert.equal(await page.locator('button:has-text("Email me a code")').count(), 0, 'confirmed by the sign-up code');

// ---- passkeys, with a virtual authenticator that behaves like a phone's screen lock
const cdp = await mia.ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await security(); await page.waitForSelector('#passkeyForm'); await t.see(mia, 'None yet.'); await look('4-security');
await page.fill('#kpw', 'not the password'); await page.click('#passkeyForm button[type=submit]'); await t.see(mia, 'That password is not right.');
await page.fill('#kpw', t.PASSWORD); await page.click('#passkeyForm button[type=submit]'); await t.see(mia, 'Passkey added'); await page.waitForSelector('.key-row:has-text("Passkey")');
assert.equal(await page.inputValue('#kpw'), '', 'the password is cleared after use'); assert.equal((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length, 1);
await page.fill('#kpw', t.PASSWORD); await page.click('#passkeyForm button[type=submit]'); await t.see(mia, 'already has a passkey');
await look('5-security-key');
await signOut(); await page.waitForSelector('button.pk-in'); await page.click('button.pk-in'); await page.waitForSelector('.tabs');
// closing the phone's sheet is not an error, but it is never silent: the page says nothing was used and how to add one
await signOut(); await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
await page.click('button.pk-in'); await t.see(mia, 'No passkey was used'); await page.waitForSelector('button.pk-in:not([disabled])'); assert.equal(await page.locator('.tabs').count(), 0); assert.equal(await page.locator('text=did not work').count(), 0);
await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });

// ---- forgotten password
await page.click('button:has-text("Forgot password?")'); assert.equal(await screen(), 'forgot'); await look('6-forgot');
await page.goBack(); await page.waitForSelector('#authForm'); // Back returns to sign in
await page.click('button:has-text("Forgot password?")'); await page.fill('#em', mia.email); await page.click('#forgotForm button[type=submit]'); await page.waitForSelector('#npw');
let reset = code; // the reset mail is sent after the answer
for (let i = 0; i < 50 && reset === code; i++) { await page.waitForTimeout(100); reset = await t.mailCode(mia, mia.email); }
const NEXT = 'a different passphrase';
await page.fill('#otpc', reset); assert.ok(await page.locator('#codeForm').count(), 'a reset waits for the new password');
await page.fill('#npw', 'short'); await page.click('#codeForm button[type=submit]'); await t.see(mia, 'at least 10 characters');
await page.fill('#npw', NEXT); assert.ok(!(await store()).includes(NEXT)); await look('7-reset');
assert.equal(await page.inputValue('#npw'), NEXT, 'still there after redraws'); await page.click('#codeForm button[type=submit]'); await t.see(mia, 'Password changed'); await page.waitForSelector('.tabs');
await security(); await t.see(mia, 'None yet.'); // a reset removes passkeys
// ---- change password, remove a passkey, sign out everywhere
await page.fill('#cpw', t.PASSWORD); await page.fill('#npw2', t.PASSWORD); await page.click('#passForm button[type=submit]'); await t.see(mia, 'Your current password is not right.');
await page.fill('#cpw', NEXT); await page.fill('#npw2', t.PASSWORD); await page.click('#passForm button[type=submit]'); await t.see(mia, 'Password changed');
await cdp.send('WebAuthn.clearCredentials', { authenticatorId });
await page.fill('#kpw', t.PASSWORD); await page.click('#passkeyForm button[type=submit]'); await page.waitForSelector('.key-row');
await page.click('button[data-do=removeKey]'); await t.yes(mia); await t.see(mia, 'Passkey removed'); await t.see(mia, 'None yet.');
await page.click('button[data-do=outAll]'); await t.yes(mia); await page.waitForSelector('#authForm');
await page.fill('#em', mia.email); await page.fill('#pw', NEXT); await page.click('#authForm button[type=submit]'); await page.waitForSelector('text=/incorrect|not right|wrong/i');
await page.fill('#pw', t.PASSWORD); await page.click('#authForm button[type=submit]'); await page.waitForSelector('.tabs');

// ---- coming back from Google on the website (?code=...), or by an introduction link: the page must start and use it.
// Google and Supabase are stand-ins; the session they lead to is a real one from this API.
const session = await (await page.request.post(`${t.base}/v1/auth/login`, { data: { email: mia.email, password: t.PASSWORD } })).json();
const back = await t.person('signingoogle');
await back.ctx.addInitScript(() => { if (!sessionStorage.getItem('went')) { sessionStorage.setItem('went', '1'); localStorage.setItem('wcim.pkce', JSON.stringify({ v: 'verifier', s: 'state-1', t: Date.now() })); } });
await back.page.route('**/auth/v1/token?grant_type=pkce', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ access_token: 'stand-in' }) }));
await back.page.route('**/v1/auth/oauth/supabase', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session) }));
await back.page.goto(`${t.base}/?wcim_state=state-1&code=returned`); await back.page.waitForSelector('.tabs'); assert.ok(!back.page.url().includes('code='), 'the one-time code leaves the address bar');
const linked = await t.person('signinlink');
await linked.page.goto(`${t.base}/?intro=11111111-1111-1111-1111-111111111111`); await linked.page.waitForSelector('#authForm');


// ---- signed in with Google days ago: adding a passkey asks Google again IN PLACE. Nobody signs out, a different Google account is refused, and the right one adds the passkey.
const gina = await t.person('signingina'), g = gina.page; let pick = 'other';
await gina.ctx.route('**/config.js', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replace('"supabaseUrl":""', '"supabaseUrl":"https://google.stand-in.test"').replace('"supabaseAnonKey":""', '"supabaseAnonKey":"k"') }); });
await gina.ctx.route('https://google.stand-in.test/auth/v1/authorize**', (r) => r.fulfill({ status: 302, headers: { location: new URL(r.request().url()).searchParams.get('redirect_to') + '&code=' + pick + Date.now() } }));
await gina.ctx.route('https://google.stand-in.test/auth/v1/token**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify({ access_token: `google-${pick}-${'x'.repeat(30)}` }) }));
const gKeys = await gina.ctx.newCDPSession(g); await gKeys.send('WebAuthn.enable');
await gKeys.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
pick = 'gina'; await g.goto(t.base); await g.click('button.google'); await t.agree(gina); await t.chooseUsername(gina, 'gina.google');
const token = () => g.evaluate(() => JSON.parse(localStorage.getItem('wcim.session')).token), mine = await token();
const db = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-t', '-A', '-c', q]).toString().trim(); db(`update auth_sessions set created_at = now() - interval '3 days' where user_id = (select id from users where email = 'gina@google.test')`);
const toSecurity = async () => { await t.tab(gina, 'Profile'); await g.click('button.rowlink:has-text("Account & security")'); await g.waitForSelector('#passkeyForm'); };
await toSecurity(); await g.click('#passkeyForm button[type=submit]'); await g.waitForSelector('button[data-do=keyGoogle]'); await t.see(gina, 'You stay signed in'); await t.noSideScroll(gina, 'confirm with Google'); await t.shot(gina, 'confirm-google');
pick = 'other'; await g.click('button[data-do=keyGoogle]'); await t.see(gina, 'That is a different Google account'); assert.equal(await token(), mine, 'still the same person, still signed in'); assert.equal(await g.locator('.key-row').count(), 0);
pick = 'gina'; await g.waitForSelector('button[data-do=keyGoogle]'); await g.click('button[data-do=keyGoogle]'); await t.see(gina, 'Passkey added'); await g.waitForSelector('.key-row'); assert.equal(await token(), mine, 'never signed out');
assert.equal(db(`select count(*) from users where email = 'other@google.test'`), '0', 'the other Google account did not get an Olora account'); assert.ok(!g.url().includes('code='));

await t.stop();
t.done('E2E signin');
