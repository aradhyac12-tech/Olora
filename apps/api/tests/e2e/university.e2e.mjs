// Browser e2e: University Connect. A member adds OshSU, starts MyEDU verification, uploads a document; a reviewer reviews it in the staff tools;
// the member's label is "Document reviewed", never "confirmed"; MyEDU is only ever a link; no password field exists anywhere in the flow.
// Usage: node university.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
const clean = async (p, label) => { await p.page.waitForTimeout(450); assert.deepEqual(await p.page.evaluate(audit, p.page.viewportSize().width < 700), [], `${p.name}: ${label}`); await t.noSideScroll(p, label); };

await t.start();
const stu = await t.person('unistu'), rev = await t.person('unirev');
await t.register(stu, 'Aida Sadykova', 'aida.sadykova'); await t.register(rev, 'Rita Reviewer', 'rita.reviewer');
execFileSync('node', ['scripts/grant-role.mjs', 'grant', rev.email, 'verification_reviewer'], { stdio: 'pipe', env: process.env });

await t.trust(stu, 'Education');
await stu.page.waitForSelector('#uniAddForm');
assert.ok((await stu.page.textContent('body')).includes('does not collect your MyEDU password'), 'the notice is shown');
await stu.page.waitForSelector('#uniI', { state: 'visible' }); await stu.page.waitForSelector('#uniF', { state: 'attached' });
await stu.page.click('#uniAddForm button[type=submit]'); await t.see(stu, 'self-declared');
assert.ok(!/institution confirmed|verified by/i.test(await stu.page.textContent('main, body')), 'a self-declared record claims nothing');
await t.shot(stu, '1-added'); await clean(stu, 'education');
await stu.page.click('button[data-do=uniStart]'); await stu.page.waitForSelector('button[data-do=uniPortal]');
assert.equal(await stu.page.locator('input[type=password]').count(), 0, 'no password field exists anywhere in the flow');
assert.equal(await stu.page.getAttribute('button[data-do=uniPortal]', 'data-url'), 'https://myedu2.oshsu.kg/', 'the official portal address');
const [popup] = await Promise.all([stu.ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null), stu.page.click('button[data-do=uniPortal]')]); if (popup) await popup.close();
assert.ok((await stu.page.textContent('body')).includes('does not verify anything by itself'), 'returning from the portal is stated to prove nothing');
await t.shot(stu, '2-session'); await clean(stu, 'session');
writeFileSync('/tmp/uni-e2e.pdf', `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${'e2e '.repeat(60)}${Date.now()}\nxref\n0 1\ntrailer << /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`);
await stu.page.setInputFiles('#uniFile', '/tmp/uni-e2e.pdf'); await stu.page.fill('#uniName', 'Sadykova Aida'); await stu.page.click('#uniUploadForm button[type=submit]');
await t.see(stu, 'review pending');
assert.ok(!(await stu.page.textContent('body')).match(/%PDF|contentBase64/), 'the file is never echoed back to the page');
await t.shot(stu, '3-pending');

await t.tab(rev, 'Profile'); await rev.page.reload(); await rev.page.waitForSelector('.tabs'); await t.tab(rev, 'Profile');
await rev.page.click('button.rowlink:has-text("Open tools")'); await t.chip(rev, 'University evidence');
await rev.page.waitForSelector('button[data-do=uniOpenCase]'); await t.shot(rev, '1-queue');
await rev.page.click('button[data-do=uniOpenCase]'); await rev.page.waitForSelector('#uniDecide');
assert.ok((await rev.page.textContent('body')).includes('No text was read'), 'the reviewer is told what the system did not check');
await rev.page.fill('#udN', 'Aida Sadykova'); await rev.page.click('#uniDecide button[type=submit]'); await t.see(rev, 'Recorded');

await stu.page.reload(); await t.trust(stu, 'Education'); await t.see(stu, 'Document reviewed by OLOra');
const body = await stu.page.textContent('body'); assert.ok(body.includes('not confirmation by the university'), 'the label says what it is not'); assert.ok(!/Institution confirmed(?! through)/.test(body.replace('Your document was confirmed through', '')), 'never confirmed');
await t.shot(stu, '4-reviewed'); await clean(stu, 'reviewed');
await t.stop(); console.log('university e2e: PASSED');
