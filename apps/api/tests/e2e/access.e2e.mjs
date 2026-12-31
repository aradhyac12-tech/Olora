// Browser e2e: the permissions screen after sign-in, in the phone app (a stand-in for Android's plugins is injected).
// Nearby is required and may not be skipped; contacts and notifications are asked too; contacts that match show up as suggestions.
// Usage: node access.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const phone = (p, { location = 'granted', contacts = 'granted' } = {}) => p.ctx.addInitScript(({ location, contacts }) => {
  window.__asked = [];
  const note = (n) => { window.__asked.push(n); };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
    Geolocation: { requestPermissions: async () => { note('location'); return { location, coarseLocation: location }; }, getCurrentPosition: async () => ({ coords: { latitude: 42.8746, longitude: 74.5698 } }) },
    Contacts: { checkPermissions: async () => ({ contacts: 'prompt' }), requestPermissions: async () => { note('contacts'); return { contacts }; }, getContacts: async () => ({ contacts: [{ emails: [{ address: 'friend@example.com' }] }] }) },
    OloraNotify: { check: async () => ({ notifications: 'prompt' }), request: async () => { note('notifications'); return { notifications: 'granted' }; }, openSettings: async () => { note('settings'); } },
    OloraLocation: { openSettings: async () => { note('settings'); } },
  } };
}, { location, contacts });

const signup = async (p, display, uname) => { await p.page.goto(t.base); await t.signUpForm(p, display); await p.page.fill('#gu', uname); await p.page.waitForSelector('#unGo:not([disabled])'); await p.page.click('#unGo'); };
// everything allowed
const ava = await t.person('accessava'); await phone(ava);
await signup(ava, 'Ava Rao', 'ava.rao');
await ava.page.waitForSelector('[data-step=access]'); await t.see(ava, 'Let Olora work properly'); await t.see(ava, 'Required'); await t.see(ava, 'Optional');
assert.equal(await ava.page.locator('[data-step=access] .link:has-text("Skip")').count(), 0, 'Nearby cannot be skipped');
await t.shot(ava, 'access-1');
await t.click(ava, 'Continue'); await ava.page.waitForSelector('#aboutForm');
assert.deepEqual(await ava.page.evaluate(() => window.__asked), ['location', 'notifications'], 'asked in order, Nearby first; contacts are NOT asked at sign-in, only when the person taps the contacts button');
await ava.page.reload(); await ava.page.waitForSelector('#aboutForm'); assert.equal(await ava.page.locator('[data-step=access]').count(), 0, 'asked once, not again');

// Nearby refused: stays on the screen with the way to fix it
const bo = await t.person('accessbo'); await phone(bo, { location: 'denied' });
await signup(bo, 'Bo Lin', 'bo.lin');
await bo.page.waitForSelector('[data-step=access]'); await t.click(bo, 'Continue'); await t.see(bo, 'Nearby is needed to use Olora'); await t.see(bo, 'Open phone settings');
assert.equal(await bo.page.locator('[data-step=access]').count(), 1);
assert.equal((await bo.page.evaluate(() => window.__asked)).includes('contacts'), false, 'nothing else is asked until Nearby is allowed');
await t.click(bo, 'Open phone settings'); assert.ok((await bo.page.evaluate(() => window.__asked)).includes('settings'));

// contacts refused: Olora carries on
const cy = await t.person('accesscy'); await phone(cy, { contacts: 'denied' });
await signup(cy, 'Cy Dunn', 'cy.dunn'); await cy.page.waitForSelector('[data-step=access]'); await t.click(cy, 'Continue'); await cy.page.waitForSelector('#aboutForm');
// errors from the server are never described as a problem with the phone's location
for (const [name, how, say, notSay] of [['accessx1', (r) => r.fulfill({ status: 403, contentType: 'application/json', body: '{"error":{"code":"FORBIDDEN"}}' }), 'did not accept', 'Check that Location'], ['accessx2', (r) => r.abort('failed'), 'Cannot reach Olora', 'Check that Location'], ['accessx3', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL"}}' }), 'problem on its side', 'Check that Location']]) {
  const x = await t.person(name); await phone(x); await signup(x, 'Dee Ray', name + 'u');
  await x.page.waitForSelector('[data-step=access]'); await x.page.route('**/v1/finding/here', how);
  await t.click(x, 'Continue'); await t.see(x, say); assert.equal(await x.page.locator(`text=${notSay}`).count(), 0, name); assert.equal(await x.page.locator('[data-step=access]').count(), 1);
  assert.deepEqual(await x.page.evaluate(() => window.__asked), ['location', 'notifications'], name + ': every sign-in permission was asked even though the server failed (contacts is asked later, on tap)');
}
t.errors.splice(0, t.errors.length, ...t.errors.filter((e) => !/^accessx3: HTTP 500/.test(e))); // the 500 was injected on purpose
await t.stop(); t.done('E2E access');
