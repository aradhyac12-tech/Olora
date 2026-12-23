// Browser e2e: the sign-in page only promises a passkey when the server AND this browser can use one.
// Loading, available, unavailable (server off / browser cannot) and temporarily unavailable (server not reachable, then recovers).
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const base = process.argv[3];
const state = (p) => p.page.getAttribute('[data-passkey]', 'data-passkey').catch(() => null);
const states = (p) => p.page.locator('[data-passkey]').evaluateAll((els) => els.map((e) => e.getAttribute('data-passkey')));

// ---- loading, then available (real server, real browser with WebAuthn)
const ok = await t.person('pkok');
let release; const gate = new Promise((r) => { release = r; });
await ok.page.route('**/v1/auth/options', async (route) => { await gate; await route.continue(); });
await ok.page.goto(base); await ok.page.waitForSelector('#authForm');
await ok.page.waitForSelector('button[data-passkey=loading][disabled]');
assert.equal(await ok.page.locator('button[data-do=passkeyIn]').count(), 0, 'no usable passkey action while the server has not answered');
release(); await ok.page.waitForSelector('button[data-passkey=available][data-do=passkeyIn]:not([disabled])');
assert.deepEqual(await states(ok), ['available']);

// ---- server answers "passkeys are off": nothing usable is shown, and the reason is stated
const off = await t.person('pkoff');
await off.page.route('**/v1/auth/options', async (route) => { const res = await route.fetch(); const j = await res.json(); await route.fulfill({ response: res, json: { ...j, passkeys: null } }); });
await off.page.goto(base); await off.page.waitForSelector('#authForm'); await off.page.waitForSelector('[data-passkey=unavailable]');
assert.equal(await off.page.locator('button[data-do=passkeyIn]').count(), 0); await t.see(off, 'Passkeys are not available here');
assert.ok(await off.page.locator('#authForm').count() === 1, 'email sign-in is still there');

// ---- this browser has no WebAuthn although the server offers it
const nowebauthn = await t.person('pkno');
await nowebauthn.ctx.addInitScript(() => { try { delete window.PublicKeyCredential; Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true }); } catch (e) { /* ignore */ } });
await nowebauthn.page.goto(base); await nowebauthn.page.waitForSelector('[data-passkey=unavailable]');
assert.equal(await nowebauthn.page.locator('button[data-do=passkeyIn]').count(), 0);

// ---- the server cannot be asked right now: temporarily unavailable, with a retry that recovers
const tmp = await t.person('pktmp'); let down = true;
await tmp.page.route('**/v1/auth/options', async (route) => { if (down) return route.abort('failed'); return route.continue(); });
await tmp.page.goto(base); await tmp.page.waitForSelector('[data-passkey=temporary]', { timeout: 90_000 });
assert.equal(await tmp.page.locator('button[data-do=passkeyIn]').count(), 0); await t.see(tmp, 'temporarily unavailable');
assert.equal(await tmp.page.locator('#authForm').count(), 1, 'email sign-in still works');
down = false; await tmp.page.click('button[data-do=passkeyRetry]');
await tmp.page.waitForSelector('button[data-passkey=available][data-do=passkeyIn]');

// ---- the register screen never advertises a passkey
const reg = await t.person('pkreg'); await reg.page.goto(base); await reg.page.waitForSelector('#authForm');
if (await reg.page.locator('#swap').count()) { await reg.page.click('#swap'); await reg.page.waitForFunction(() => document.querySelector('.auth[data-screen]')?.getAttribute('data-screen') === 'register'); assert.deepEqual(await states(reg), []); }

// ---- in the Android app: a refusal is named for what it is, also when an older app passes it on as a plain failure
for (const [code, message, says] of [['FAILED', 'The incoming request cannot be validated', 'has not linked this app'], ['DOMAIN', 'RP ID cannot be validated.', 'has not linked this app'], ['NONE', 'No credentials available', 'There is no passkey for Olora on this phone yet'], ['FAILED', 'Something else', 'could not be used on this device']]) {
  const app = await t.person('pkapp'); await app.ctx.addInitScript(([c, m]) => { window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { OloraPasskey: { get: () => Promise.reject({ code: c, message: m }) } } }; }, [code, message]);
  await app.page.goto(base); await app.page.waitForSelector('button[data-do=passkeyIn]:not([disabled])'); await app.page.click('button[data-do=passkeyIn]'); await t.see(app, says); await app.ctx.close();
}

await t.stop(); t.done('E2E passkeystate');
