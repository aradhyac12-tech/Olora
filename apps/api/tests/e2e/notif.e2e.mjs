// Notifications settings: the browser is never asked before a tap and an explanation; quiet hours are saved.
// Real delivery to a browser or a phone cannot be tested here (NOT TESTED); this covers what the person sees and what is stored.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('notifana', t.PHONE);
await t.register(ana, 'Ana Notif', 'ana.notif'); await t.finishSetup(ana, false).catch(() => {});
// The browser's permission is injected, never taken from whatever Chrome reports: states are denied, default, granted and unsupported.
await ana.page.addInitScript(() => {
  window.__asked = 0; const st = sessionStorage.getItem('npstate'); if (!st) return;
  if (st === 'unsupported') { delete window.PushManager; return; }
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => st });
  Notification.requestPermission = function () { window.__asked++; return Promise.resolve(st); };
});
const openSettings = async (state) => { await ana.page.evaluate((x) => sessionStorage.setItem('npstate', x), state); await ana.page.reload(); await t.tab(ana, 'Profile'); await ana.page.click('button.rowlink:has-text("Settings")'); await t.see(ana, 'Notifications'); };
await openSettings('denied'); await t.see(ana, 'blocked for Olora in this browser');
assert.equal(await ana.page.locator('button[data-do=wpAllow]').count(), 0, 'denied: no button that cannot work');
await openSettings('unsupported'); assert.equal(await ana.page.locator('text=Browser notifications').count(), 0, 'unsupported: nothing is offered');
assert.equal(await ana.page.locator('button[data-do=wpAllow]').count(), 0, 'unsupported: no button that cannot work');
await openSettings('granted'); await t.see(ana, 'Turn on');
assert.equal(await ana.page.locator('button[data-do=wpAllow]').count(), 1, 'granted but not subscribed: the card offers to turn it on');
assert.equal(await ana.page.evaluate(() => window.__asked), 0, 'granted: nothing is requested just by opening settings');
await openSettings('default'); await t.see(ana, 'Turn on');
assert.equal(await ana.page.evaluate(() => window.__asked), 0, 'the browser is not asked just by opening settings');
await t.see(ana, 'Your browser will ask you next'); await t.see(ana, 'Never a name or a message'); // the explanation stands above the button, so the browser asks only after it was read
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
