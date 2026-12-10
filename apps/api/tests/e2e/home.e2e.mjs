// Browser e2e: the Home tab. A new person sees a neutral Living Thread, no orb, nothing invented; the cards moved out of Discover live on Home only.
// Usage: node home.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const hal = await t.person('homehal'); await t.register(hal, 'Hal Moss', 'hal.moss');
await hal.page.waitForSelector('.home-moment'); await t.see(hal, 'Hal');
assert.equal(await hal.page.locator('.home-moment[data-mood=empty]').count(), 1, 'neutral welcome with no data');
assert.equal(await hal.page.locator('.orb-canvas, .orb').count(), 0, 'no orb on Home');
await t.see(hal, 'People worth knowing'); assert.equal(await hal.page.locator('section.card:has-text("Your week"), section.card:has-text("Relationship Journal"), section.card:has-text("Recent activity")').count(), 0, 'no Journal, no Your week, and no activity card when nothing happened');
for (const w of [320, 390, 768, 1280]) { await hal.page.setViewportSize({ width: w, height: 800 }); await hal.page.waitForTimeout(300); await t.noSideScroll(hal, `home ${w}`); }
assert.deepEqual(await hal.page.evaluate(audit, false), [], 'home audit');
await t.shot(hal, 'home-new');
await t.tab(hal, 'Discover'); await t.moreWays(hal);
assert.equal(await hal.page.locator('section.card:has-text("People worth knowing"), section.card:has-text("Recent activity")').count(), 0, 'not repeated in Discover');
await t.see(hal, 'Needs-based search');
await hal.page.click('nav.tabs button:has-text("Home")'); await hal.page.waitForSelector('.home-moment');
await hal.page.click('button:has-text("Find more people")'); await t.see(hal, 'Find people');
await t.stop(); t.done('E2E home');
