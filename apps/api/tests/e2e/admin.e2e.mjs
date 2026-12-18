// Browser e2e: the administrator's member screens, contact details, blocking and the blocked member's screen.
// Usage: node admin.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
const [, , , base] = process.argv;
const clean = async (p, label) => { await p.page.waitForTimeout(450); assert.deepEqual(await p.page.evaluate(audit, p.page.viewportSize().width < 700), [], `${p.name}: ${label}`); await t.noSideScroll(p, label); };

await t.start();
const boss = await t.person('boss'), mem = await t.person('mira');
await t.register(boss, 'Aradhya Admin', 'aradhya.admin');
await t.register(mem, 'Mira Das', 'mira.das');
// a member changes their number; a bad one is explained
await t.tab(mem, 'Profile'); await mem.page.click('button.rowlink:has-text("Settings")'); await mem.page.click('button.rowlink:has-text("Account & Security")'); await mem.page.waitForSelector('#phoneForm');
await mem.page.click('.cc button[data-k=IN]'); await mem.page.fill('#pp', '98765'); await mem.page.click('#phoneForm button[type=submit]'); await t.see(mem, 'Enter your 10-digit mobile number.');
await mem.page.fill('#pp', '+44 20 7946 0958'); await mem.page.click('#phoneForm button[type=submit]'); await t.see(mem, 'Only Indian (+91) and Kyrgyz (+996) numbers');
await mem.page.fill('#pp', '+91 98765 43210'); await mem.page.click('#phoneForm button[type=submit]'); await t.see(mem, 'Number saved');
await mem.page.waitForFunction(() => document.getElementById('pp').value === '98765 43210');
await t.shot(mem, '1-number');
await t.tab(mem, 'Profile'); await mem.page.waitForSelector('.card.list'); await mem.page.waitForTimeout(600);
assert.equal(await mem.page.locator('.admin-entry').count(), 0, 'members have no admin card');

execFileSync('node', ['scripts/grant-role.mjs', 'grant', boss.email, 'admin'], { stdio: 'pipe', env: process.env });
await boss.page.reload(); await boss.page.waitForSelector('.tabs'); await t.tab(boss, 'Profile');
await boss.page.click('.admin-entry button'); await boss.page.waitForSelector('h1:has-text("Admin")'); await boss.page.click('button[data-do=staffSection][data-k=members]');
await boss.page.waitForSelector('.members');
assert.doesNotMatch(await boss.page.locator('.members').innerText(), /@example\.test|98765/, 'no contact details in the list');
await clean(boss, 'members'); await t.shot(boss, '2-members');
await boss.page.fill('#mq', '98765 43210'); await boss.page.click('#memberSearch button[type=submit]');
await boss.page.waitForFunction(() => document.querySelectorAll('.members button').length === 1);
await boss.page.click('.members button:has-text("Mira Das")');
await boss.page.waitForSelector(`a[href="mailto:${mem.email}"]`); await boss.page.waitForSelector('a[href="tel:+919876543210"]');
await clean(boss, 'member'); await t.shot(boss, '3-member');
// a permanent block needs a real reason
await boss.page.selectOption('#bd', ''); await boss.page.fill('#br', 'Spam'); await t.click(boss, 'Block'); await t.see(boss, 'at least 20 characters');
await boss.page.selectOption('#bd', '7'); await boss.page.fill('#br', 'Sent the same unwanted request many times.'); await boss.page.click('form[data-form=blockForm] button.danger'); await t.yes(boss);
await boss.page.waitForSelector('form[data-form=unblockForm]'); await t.shot(boss, '4-blocked');

await t.tab(mem, 'Connections'); await mem.page.reload().catch(() => undefined); await mem.page.waitForSelector('h1:has-text("Your account is blocked")');
await t.see(mem, 'Sent the same unwanted request many times.');
assert.equal(await mem.page.locator('.tabs').count(), 0);
await clean(mem, 'blocked screen'); await t.shot(mem, '5-blocked-screen');
await t.click(mem, 'Download my data or delete my account'); await mem.page.waitForSelector('#delForm');
const [file] = await Promise.all([mem.page.waitForEvent('download'), mem.page.click('button[data-do=export]')]); assert.ok(file);
await mem.page.click('button.back'); await mem.page.waitForSelector('form[data-form=appealForm]');
await mem.page.fill('form[data-form=appealForm] textarea', 'I did not know it had been sent more than once.'); await t.click(mem, 'Send appeal');
await t.see(mem, 'waiting for a review');

await boss.page.click('button.back'); await boss.page.waitForSelector('.members');
await t.chip(boss, 'Blocked'); await boss.page.click('.members button:has-text("Mira Das")');
await t.see(boss, 'I did not know it had been sent more than once.');
await boss.page.fill('#ur', 'Explained, and it will not happen again.'); await boss.page.click('form[data-form=unblockForm] button[type=submit]'); await boss.page.waitForSelector('form[data-form=blockForm]');
await t.click(mem, 'Check again'); await mem.page.waitForSelector('.tabs');
assert.equal(await mem.page.locator('h1:has-text("blocked")').count(), 0);
await t.stop();
t.done('E2E admin');
