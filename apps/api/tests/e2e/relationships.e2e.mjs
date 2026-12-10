// Browser e2e: the relationship milestone through the real UI, Fastify app and PostgreSQL (updated for the current screens).
// Usage: node relationships.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as t from './support.mjs';

await t.start();
const ann = await t.person('ann'), bob = await t.person('bob'), cara = await t.person('cara');
// Public home page: describes the app and links the policies before anyone signs in.
await ann.page.goto(t.base); await ann.page.waitForSelector('#authForm');
assert.ok(await ann.page.locator('h1:has-text("Meet people through people you trust")').isVisible(), 'the app is described without signing in');
for (const href of ['privacy.html', 'terms.html', 'data-deletion.html']) assert.ok(await ann.page.locator(`.about a[href="${href}"]`).isVisible(), href);
await t.noSideScroll(ann, 'public home page');
await t.register(ann, '<img src=x onerror="window.__xss=1">Ann', 'ann.lee');
await t.tab(ann, 'Discover'); await t.see(ann, 'Getting started'); assert.equal(await ann.page.locator('.public:visible').count(), 0, 'the public page is hidden once signed in');
const edit = async (who) => { await t.tab(who, 'Profile'); await t.click(who, 'Edit profile'); await who.page.waitForSelector('#profForm'); };
const setting = async (who, label) => { await t.tab(who, 'Profile'); if (label === 'Your data and account') { await who.page.click('button.rowlink:has-text("Settings")'); await who.page.click('button.rowlink:has-text("Download my data or delete")'); return; } if (label === 'Blocked people') { await who.page.click('button.rowlink:has-text("Privacy")'); await who.page.waitForSelector('button.rowlink:has-text("Blocked people")'); } await who.page.click(`button.rowlink:has-text("${label}")`); };
await edit(ann);
assert.ok((await ann.page.textContent('#unameForm')).includes('@ann.lee'), 'username shown');
assert.equal(await ann.page.evaluate(() => window.__xss), undefined, 'XSS must not execute');
assert.equal(await ann.page.locator('input[type=url], #pa').count(), 0, 'no picture link field');
// Photo: chosen from device storage, positioned in the circle, shown from the API; then removed.
// A wide picture in three vertical bands (red, green, blue) shows which part was kept.
const picture = await ann.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1800; c.height = 600; const g = c.getContext('2d'); ['#f00', '#0f0', '#00f'].forEach((k, i) => { g.fillStyle = k; g.fillRect(i * 600, 0, 600, 600); }); return c.toDataURL('image/png').split(',')[1]; });
const choose = async (file) => { await ann.page.setInputFiles('#photoFile', file); await ann.page.waitForSelector('dialog.crop[open]'); };
const view = async () => (await ann.page.getAttribute('.crop-stage', 'data-view')).split(' ').map(Number);
const wide = { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') };
await choose(wide); assert.deepEqual(await view(), [600, 0, 600], 'starts centred and filling the circle');
await ann.page.keyboard.press('Escape'); await ann.page.waitForSelector('dialog.crop', { state: 'detached' });
assert.equal(await ann.page.locator('.photo-edit img.av').count(), 0, 'cancelling uploads nothing');
await choose(wide);
await ann.page.keyboard.press('+'); assert.ok((await view())[2] < 600, 'keyboard zooms');
await ann.page.fill('#cropZoom', '2'); assert.equal((await view())[2], 300, 'slider zooms');
await ann.page.fill('#cropZoom', '1');
const box = await ann.page.locator('.crop-stage').boundingBox(), mid = [box.x + box.width / 2, box.y + box.height / 2];
await ann.page.mouse.move(...mid); await ann.page.mouse.down(); await ann.page.mouse.move(mid[0] + box.width * 3, mid[1] + 200, { steps: 8 }); await ann.page.mouse.up();
assert.deepEqual(await view(), [0, 0, 600], 'dragging moves the picture and stops at its edge');
await ann.page.mouse.move(...mid); await ann.page.mouse.wheel(0, -400); await ann.page.waitForFunction(() => Number(document.querySelector('.crop-stage').getAttribute('data-view').split(' ')[2]) < 600); // scrolling zooms
await t.noSideScroll(ann, 'photo crop'); await t.shot(ann, '1-crop');
// A failed upload keeps the position and can be retried.
await ann.page.route('**/v1/profile/photo', (r) => r.abort(), { times: 1 });
await ann.page.click('button[data-crop=use]'); await ann.page.waitForFunction(() => document.querySelector('.crop-error').textContent.length > 0);
await ann.page.click('button[data-crop=use]'); await t.see(ann, 'Photo updated'); await ann.page.waitForSelector('dialog.crop', { state: 'detached' });
await ann.page.waitForFunction(() => { const i = document.querySelector('.photo-edit img.av'); return i && i.complete && i.naturalWidth > 200 && i.naturalWidth <= 480 && i.naturalWidth === i.naturalHeight; });
const pixel = await ann.page.evaluate(async () => { const i = document.querySelector('.photo-edit img.av'); const r = await (await fetch(i.src)).blob(); const b = await createImageBitmap(r); const c = document.createElement('canvas'); c.width = c.height = 1; c.getContext('2d').drawImage(b, b.width / 2, b.height / 2, 1, 1, 0, 0, 1, 1); return [...c.getContext('2d').getImageData(0, 0, 1, 1).data]; });
assert.ok(pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60, `the chosen (red) part was uploaded, got ${pixel}`);
await t.shot(ann, '1-edit-profile');
// A phone picker may give no file type; the picture still opens.
await choose({ name: 'IMG_0001', mimeType: 'application/octet-stream', buffer: Buffer.from(picture, 'base64') }); await ann.page.click('button[data-crop=cancel]');
await ann.page.setInputFiles('#photoFile', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') }); await t.see(ann, 'That picture could not be opened');
await ann.page.setInputFiles('#photoFile', { name: 'IMG_2.heic', mimeType: 'image/heic', buffer: Buffer.from('\0\0\0\x18ftypheic') }); await t.see(ann, 'cannot open HEIC');
assert.equal(await ann.page.locator('dialog.crop').count(), 0);
await ann.page.click('button[data-do=rmPhoto]'); await t.yes(ann); await t.see(ann, 'Photo removed'); assert.equal(await ann.page.locator('.photo-edit img.av').count(), 0);

// Controls that had no handler before this release: save profile, privacy toggle, add/remove handle, export.
await ann.page.fill('#ph', 'Solar engineer'); await ann.page.click('#profForm button[type=submit]'); await t.see(ann, 'Profile saved');
await ann.page.reload(); await edit(ann); assert.equal(await ann.page.inputValue('#ph'), 'Solar engineer', 'profile persisted');
await setting(ann, 'Privacy'); await t.toggle(ann, 'acceptsIntroductions', true); await t.toggle(ann, 'acceptsIntroductions', false);
await edit(ann);
await ann.page.selectOption('#ip', 'github'); await ann.page.fill('#iu', 'annlee'); await ann.page.click('#idForm button[type=submit]'); await t.see(ann, 'Self-declared · not verified');
await ann.page.click('button[data-do=rmId]'); await t.see(ann, 'None added.');
await setting(ann, 'Your data and account'); const download = ann.page.waitForEvent('download'); await t.click(ann, 'Download my data');
const exported = JSON.parse(await readFile(await (await download).path(), 'utf8')); assert.ok(JSON.stringify(exported).includes('ann@example.test'), 'export contains own data');
await t.shot(ann, '1-profile');

// Bob confirms his email, finds Ann by username, checks it is her, and sends a request
await t.register(bob, 'Bob', 'bob.k'); await t.confirmEmail(bob);
await t.lookup(bob, 'Ann.Lee'); await t.see(bob, 'Is this the person you are looking for?');
assert.equal(await bob.page.locator('#requestForm').count(), 0, 'no action before the person is confirmed');
await t.click(bob, 'Yes, this is them'); await t.openDirect(bob);
await bob.page.selectOption('#rt', 'colleague'); await bob.page.fill('#nt', 'Same team <b>hi</b>'); await bob.page.click('#requestForm button[type=submit]');
await t.see(bob, 'pending request'); await t.shot(bob, '1-requested');
// Ann sees a pending request that needs HER answer; confirms independently
await t.tab(ann, 'Connections'); await t.see(ann, 'Needs your answer'); assert.equal(await ann.page.locator('.msg b').count(), 0, 'note is text');
await ann.page.click('button[data-do=confirm]'); await ann.page.waitForSelector('.pill.ok:has-text("Connected")');
await t.tab(bob, 'Connections'); await bob.page.waitForSelector('.pill.ok:has-text("Connected")');
await bob.page.click('button[data-do=connMore]'); await bob.page.locator('input[data-do=perm]').click(); await t.see(bob, 'Not used for introduction routes right now.');
await bob.page.locator('input[data-do=perm]').click(); await t.see(bob, 'Active for introduction routes.'); await t.shot(bob, '2-connected');

// anti-enumeration: unknown name and hidden user look identical
await t.register(cara, 'Cara', 'cara.z');
await t.lookup(cara, 'nobody.here'); await cara.page.waitForSelector('.empty[role=alert]'); const unknownText = (await cara.page.textContent('.empty[role=alert]')).trim();
await setting(ann, 'Privacy'); await ann.page.waitForSelector('input[data-k=discoverable]'); await t.toggle(ann, 'discoverable', false);
await cara.page.reload(); await t.lookup(cara, 'ann.lee'); await cara.page.waitForSelector('.empty[role=alert]'); assert.equal((await cara.page.textContent('.empty[role=alert]')).trim(), unknownText, 'hidden == unknown');

// Bob blocks Ann; Ann is not told
await t.tab(bob, 'Connections'); if (!(await bob.page.locator('button[data-do=blockConn]').count())) await bob.page.click('button[data-do=connMore]'); await bob.page.click('button[data-do=blockConn]'); await t.yes(bob); await t.see(bob, 'Blocked');
await t.tab(ann, 'Connections'); await ann.page.waitForTimeout(300); await ann.page.click('summary:has-text("Past connections")'); await ann.page.waitForSelector('.pill:has-text("Connection ended")');
assert.ok(!(await ann.page.locator('.view-shell').textContent()).toLowerCase().includes('blocked you'), 'blocked user is not told');
for (const name of ['Home', 'Discover', 'Connections', 'Introduction', 'Profile']) { await t.tab(ann, name); await ann.page.waitForTimeout(300); await t.noSideScroll(ann, name); }
await setting(bob, 'Blocked people'); await t.click(bob, 'Unblock'); await t.see(bob, 'You have not blocked anyone.');
// Sign out clears what was on screen
await t.tab(bob, 'Profile'); await bob.page.click('button.signout'); await bob.page.waitForSelector('#authForm'); assert.ok(!(await bob.page.content()).includes('bob@example.test'));
await t.stop(); t.done('E2E relationships');
