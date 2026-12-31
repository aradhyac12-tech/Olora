// Browser e2e (fake phone plugins, real API and database): the contact scan from the person's side.
// A 250-contact address book with duplicates, junk and a phone number without a country code; a dropped connection halfway, resumed;
// access taken away afterwards. The only thing faked is the phone's Contacts plugin; everything the server decides is real.
// Usage: node contacts.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const open = async (p) => { await t.tab(p, 'Discover'); await t.moreWays(p); await p.page.click('button.rowlink:has-text("Nearby and contacts")'); await t.see(p, 'Look through my contacts'); };

// the member who can be found
const mem = await t.person('cscanmem'); await t.register(mem, 'Mia Found', 'mia.found'); await t.confirmEmail(mem); await open(mem);
await mem.page.click('summary:has-text("Who can find me through contacts")'); await mem.page.click('button[data-do=findSet][data-k=byContacts][data-v=on]'); await mem.page.waitForSelector('button[data-do=findSet][data-k=byContacts][data-v=off]:not([disabled])');

// the person looking through their contacts, on a phone with a fake Contacts plugin
const fin = await t.person('cscanfin');
await fin.ctx.addInitScript((memberEmail) => {
  const filler = Array.from({ length: 249 }, (_, i) => ({ emails: [{ address: `Nobody${i}@Example.test ` }] }));
  const book = [{ emails: [{ address: ' ' + memberEmail.toUpperCase() }, { address: 'junk' }] }, ...filler, { emails: [{ address: memberEmail }] }, { phones: [{ number: '0555 123 456' }] }, { name: 'No details' }];
  window.__perm = sessionStorage.getItem('perm') || 'prompt'; window.__asked = [];
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
    Geolocation: { requestPermissions: async () => ({ location: 'granted', coarseLocation: 'granted' }), getCurrentPosition: async () => ({ coords: { latitude: 42.87, longitude: 74.56 } }) },
    Contacts: { checkPermissions: async () => ({ contacts: window.__perm }), requestPermissions: async () => { window.__asked.push('contacts'); if (window.__perm === 'prompt') { window.__perm = 'granted'; sessionStorage.setItem('perm', 'granted'); } return { contacts: window.__perm }; }, getContacts: async () => { if (window.__perm !== 'granted') throw new Error('denied'); return { contacts: book }; } },
    OloraNotify: { check: async () => ({ notifications: 'granted' }), request: async () => ({ notifications: 'granted' }), openSettings: async () => {} },
    OloraLocation: { openSettings: async () => {} },
  } };
}, mem.email);
let posts = 0; fin.page.on('request', (r) => { if (r.url().includes('/v1/finding/contacts')) posts++; });
await fin.page.goto(t.base); await t.signUpForm(fin, 'Fin Looker'); await fin.page.fill('#gu', 'fin.looker'); await fin.page.waitForSelector('#unGo:not([disabled])'); await fin.page.click('#unGo');
await fin.page.waitForSelector('[data-step=access]'); await t.click(fin, 'Continue'); await t.finishSetup(fin, true);
// allowing contacts in the permissions step reads and sends nothing: Home only offers the button
await t.confirmEmail(fin); assert.equal(posts, 0, 'no scan before the person taps'); // looking needs a confirmed email, not the person's own opt-in
await open(fin);
await fin.page.waitForSelector('button[data-do=findContacts][data-mode=email]'); assert.equal(await fin.page.locator('button[data-do=findSet][data-k=byContacts][data-v=off]').count(), 0, 'looking through contacts does not switch on being found');
await fin.page.click('summary:has-text("What is sent, and what is not")'); await t.see(fin, 'one-way fingerprint'); assert.equal(await fin.page.locator('text=scrambled').count(), 0, 'no overstated privacy copy'); assert.equal(await fin.page.locator('text=never leave').count(), 0);

// 1. a dropped connection halfway keeps what was found and offers to continue
let seen = 0; await fin.page.route('**/v1/finding/contacts', (r) => { if (++seen === 1) return r.continue(); return r.abort('failed'); });
await fin.page.click('button[data-do=findContacts][data-mode=email]'); await fin.page.waitForSelector('button[data-do=contactsGo]'); await fin.page.click('button[data-do=contactsGo]'); // the explanation comes first; the phone's own question is asked only after Continue
await fin.page.waitForSelector('button[data-do=contactsResume]', { timeout: 30000 });
await t.see(fin, 'The connection dropped'); await t.see(fin, 'Checked 100 of'); await fin.page.waitForSelector('.route.result:has-text("mia.found")'); // found in the first chunk, kept
assert.equal(await fin.page.locator('.route.result:has-text("mia.found")').count(), 1, 'listed once, not twice');
await t.shot(fin, 'contacts-partial');

// 2. continuing finishes the rest, with an honest summary and no duplicate row
await fin.page.unroute('**/v1/finding/contacts'); await fin.page.click('button[data-do=contactsResume]'); await fin.page.waitForSelector('button[data-do=contactsResume]', { state: 'detached', timeout: 30000 });
await t.see(fin, 'left out'); await t.see(fin, 'not valid'); await t.see(fin, 'repeated'); await t.see(fin, 'Olora does not keep them');
assert.equal(await fin.page.locator('.route.result:has-text("mia.found")').count(), 1); assert.equal(await fin.page.locator('.route.result').count(), 1, 'only the real member');
const page = await fin.page.textContent('#app'); assert.ok(!page.toLowerCase().includes(mem.email.toLowerCase()), 'the address is never shown');
await t.shot(fin, 'contacts-done');

// 3. access taken away: nothing is read, nothing stale is shown
await fin.page.evaluate(() => { sessionStorage.setItem('perm', 'denied'); });
await fin.page.reload(); await open(fin); await fin.page.waitForSelector('button[data-do=findContacts][data-mode=email]'); await fin.page.click('button[data-do=findContacts][data-mode=email]'); await fin.page.waitForSelector('button[data-do=contactsGo]'); await fin.page.click('button[data-do=contactsGo]'); // the phone is asked once more, and says no
await t.see(fin, 'Olora cannot read your contacts'); assert.equal(await fin.page.evaluate(() => window.__asked.length), 1, 'asked once, not repeatedly'); assert.equal(await fin.page.locator('.route.result').count(), 0, 'no earlier results shown after access was removed');
t.errors.splice(0, t.errors.length, ...t.errors.filter((e) => !/Failed to load resource|net::ERR_FAILED/.test(e))); // the dropped requests were injected on purpose
await t.stop(); t.done('E2E contacts');
