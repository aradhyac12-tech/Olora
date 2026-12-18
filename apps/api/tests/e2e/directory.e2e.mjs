// Browser e2e: everyone who is available is listed on Discover, profiles are locked until connected, and the list can be filtered.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ada = await t.person('diradaa'), bek = await t.person('dirbekk');
await t.register(ada, 'Ada Directory', 'ada.dir'); await t.register(bek, 'Bek Findable', 'bek.dir');
await t.listable(bek); // being listed by name is opt-in (findable_by_name defaults to false)
await t.tab(ada, 'Discover');
await ada.page.waitForSelector('[aria-label="Everyone on Olora"] .result');
const list = await ada.page.locator('[aria-label="Everyone on Olora"] .result').allInnerTexts();
assert.ok(list.length > 0 && list.every((r) => /[Ll]ocked|Connected|Request sent/.test(r)), 'findable people are listed, each locked unless connected');
assert.ok(!list.some((r) => r.includes('@ada.dir')), 'not yourself');
await t.shot(ada, 'directory');
// filter
await ada.page.fill('#dq', '@bek.dir'); await ada.page.click('#dirFilterForm button[type=submit]');
await ada.page.waitForFunction(() => document.querySelectorAll('[aria-label="Everyone on Olora"] .result').length === 1);
const one = await ada.page.locator('[aria-label="Everyone on Olora"] .result').innerText(); assert.ok(one.includes('@bek.dir') && /[Ll]ocked/.test(one));
// open the locked profile straight from the list: no "is this them?" detour, a lock notice, a way to ask to connect
await ada.page.click('[aria-label="Everyone on Olora"] .result button[data-do=openProfile]');
await t.see(ada, 'This profile is locked'); await t.see(ada, 'Bek Findable');
await ada.page.waitForSelector('button[data-do=directOpen]');
assert.equal(await ada.page.locator('text=Is this the person you are looking for?').count(), 0);
await t.stop(); t.done('E2E directory');
