// Browser e2e: when the server says a complete profile is required, the profile step needs a photo, headline and place before the member can continue.
// Usage: node profilegate.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ada = await t.person('gatead');
await ada.page.route('**/v1/auth/options', async (r) => { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ response: res, json: { ...j, profileRequired: true } }); });
await ada.page.goto(t.base); await ada.page.waitForSelector('#authForm');
await t.createAccount(ada, 'Gate Ada'); await t.agree(ada);
await ada.page.waitForSelector('#gateForm'); await ada.page.waitForSelector('#gh');
await t.see(ada, 'Profile photo (required)');
await ada.page.fill('#gu', 'gate.ada'); await ada.page.waitForSelector('#unGo:not([disabled])'); await ada.page.click('#unGo');
await ada.page.waitForTimeout(600);
assert.equal(await ada.page.locator('#visForm').count(), 0, 'nothing is saved without photo, headline and place');
await ada.page.fill('#gh', 'Medical student'); await ada.page.fill('#gl', 'Osh'); await ada.page.click('#unGo'); await ada.page.waitForTimeout(600);
assert.equal(await ada.page.locator('#visForm').count(), 0, 'still blocked without a photo');
const pic = await ada.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#36c'; g.fillRect(0, 0, 600, 600); return c.toDataURL('image/png').split(',')[1]; });
await ada.page.setInputFiles('#photoFile', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(pic, 'base64') }); await ada.page.waitForSelector('dialog.crop[open]'); await ada.page.click('button[data-crop=use]');
await ada.page.waitForSelector('#gateForm .avatar-btn img.av', { timeout: 15000 });
await ada.page.click('#unGo'); await ada.page.waitForSelector('#aboutForm');
await t.stop();
t.done('E2E profilegate');
