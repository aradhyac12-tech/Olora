// Notifications settings: the browser is never asked before a tap and an explanation; "Not now" asks nothing; quiet hours are saved.
// Real delivery to a browser or a phone cannot be tested here (NOT TESTED); this covers what the person sees and what is stored.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('notifana', t.PHONE);
await t.register(ana, 'Ana Notif', 'ana.notif'); await t.finishSetup(ana, false).catch(() => {});
await ana.page.addInitScript(() => { window.__asked = 0; if (sessionStorage.getItem('stub')) { Object.defineProperty(Notification, 'permission', { get: () => 'default' }); Notification.requestPermission = function () { window.__asked++; return Promise.resolve('default'); }; } }); await ana.page.reload();
await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")');
await t.see(ana, 'Browser notifications'); await t.see(ana, 'blocked for Olora in this browser');
assert.equal(await ana.page.locator('button[data-do=wpAsk]').count(), 0, 'blocked: no button that cannot work');
await ana.page.evaluate(() => sessionStorage.setItem('stub', '1')); await ana.page.reload(); await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await t.see(ana, 'Turn on');
assert.equal(await ana.page.evaluate(() => window.__asked), 0, 'the browser is not asked just by opening settings');
await ana.page.click('button[data-do=wpAsk]'); await t.see(ana, 'What you will get');
assert.equal(await ana.page.evaluate(() => window.__asked), 0, 'the explanation comes before the browser question');
const text = await ana.page.locator('[aria-label="About browser notifications"]').innerText(); assert.match(text, /never show names or messages/);
await ana.page.click('button[data-do=wpNotNow]'); await t.see(ana, 'Turn on');
assert.equal(await ana.page.evaluate(() => window.__asked), 0, '"Not now" asks nothing');
// quiet hours
await ana.page.click('input[data-do=quietToggle]'); await ana.page.waitForSelector('#qhStart');
assert.equal(await ana.page.inputValue('#qhStart'), '1320'); assert.equal(await ana.page.inputValue('#qhEnd'), '420');
await ana.page.selectOption('#qhStart', '1380'); await ana.page.waitForTimeout(500);
await ana.page.reload(); await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await ana.page.waitForSelector('#qhStart');
assert.equal(await ana.page.inputValue('#qhStart'), '1380', 'quiet hours persist');
await ana.page.click('input[data-do=quietToggle]'); await ana.page.waitForSelector('#qhStart', { state: 'detached' });
await t.shot(ana, 'notif-settings');
assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); console.log('notif e2e: PASSED');
