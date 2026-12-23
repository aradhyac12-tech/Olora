// Browser e2e: everyone who is available is listed on Discover, profiles are locked until connected; there is one search box.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ada = await t.person('diradaa'), bek = await t.person('dirbekk');
await t.register(ada, 'Ada Directory', 'ada.dir'); await t.register(bek, 'Bek Findable', 'bek.dir');
await t.listable(bek); // being listed by name is opt-in (findable_by_name defaults to false)
await t.tab(ada, 'Discover');
await ada.page.waitForSelector('[aria-label="Everyone on Olora"] .result');
const list = await ada.page.locator('[aria-label="Everyone on Olora"] .result').allInnerTexts();
assert.ok(list.length > 0, 'findable people are listed'); await t.see(ada, 'Profiles open once you are connected.');
assert.ok(!list.some((r) => r.includes('@ada.dir')), 'not yourself');
await t.shot(ada, 'directory');
assert.equal(await ada.page.locator('#dirFilterForm').count(), 0, 'one search on this screen, not two');
// open the locked profile straight from the list: no "is this them?" detour, a lock notice, a way to ask to connect
await ada.page.click('[aria-label="Everyone on Olora"] .result:has-text("@bek.dir") button[data-do=openProfile]');
await t.see(ada, 'This profile is locked'); await t.see(ada, 'Bek Findable');
await ada.page.waitForSelector('button[data-do=directOpen]');
assert.equal(await ada.page.locator('text=Is this the person you are looking for?').count(), 0);
await t.stop(); t.done('E2E directory');
