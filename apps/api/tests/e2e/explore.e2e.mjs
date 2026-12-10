// Explore your network in the browser: Show more follows the server's cursor to the end without repeats, Who they know / Back keep each list as it was, and a failed page can be retried.
// Usage: node explore.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

const sql = (text) => execFileSync('psql', ['-h', 'localhost', '-p', '55432', '-U', 'wcim_test', '-d', 'wcim_test', '-Atc', text], { env: { ...process.env, PGPASSWORD: 'wcim_test_password' } }).toString().trim();
await t.start();
const me = await t.person('exme'), hub = await t.person('exhub');
await t.register(me, 'Explorer Me', 'explorer.me'); await t.register(hub, 'Hub Person', 'hub.person');
await t.confirmEmail(me); await t.confirmEmail(hub);
await t.requestConnection(me, hub);
await t.tab(hub, 'Connections'); await t.see(hub, 'Needs your answer'); await hub.page.click('button[data-do=confirm]'); await hub.page.waitForSelector('.pill.ok:has-text("Connected")');
// 45 more people, each a copy of the hub's account row (so every eligibility rule holds) with its own name, e-mail and username, each connected to the hub; one of them also knows one further person.
const N = 45;
sql(`UPDATE users SET accepts_introductions = true, discoverable = true, findable_by_name = true WHERE username = 'hub.person'`); // the hub carries introductions, and its copies are findable people
sql(`DO $$ DECLARE h uuid := (SELECT id FROM users WHERE username = 'hub.person'); n uuid; r uuid; i int;
BEGIN
  FOR i IN 1..${N + 1} LOOP
    n := gen_random_uuid(); r := gen_random_uuid();
    CREATE TEMP TABLE IF NOT EXISTS lf AS SELECT * FROM users WHERE false; TRUNCATE lf;
    INSERT INTO lf SELECT * FROM users WHERE id = h;
    UPDATE lf SET id = n, email = 'leaf' || i || '@example.test', username = 'leaf.' || lpad(i::text, 3, '0'), display_name = 'Leaf ' || lpad(i::text, 3, '0');
    INSERT INTO users SELECT * FROM lf;
    INSERT INTO relationships (id,source_user_id,target_user_id,relationship_type,direction,verification_status,permission_status,created_at) VALUES (r,h,n,'colleague','mutual','unverified','granted', now() - interval '30 days');
    INSERT INTO relationship_confirmations (relationship_id,confirming_user_id,confirmation_status,confirmed_at) SELECT r, x, 'confirmed', now() - interval '20 days' FROM unnest(ARRAY[h, n]) x;
    UPDATE relationships SET verification_status = 'confirmed', confirmed_at = now() - interval '20 days' WHERE id = r;
  END LOOP;
  -- leaf 046 is only the "further person": connected to leaf 001, not to the hub
  DELETE FROM relationships WHERE target_user_id = (SELECT id FROM users WHERE username = 'leaf.046');
END $$;`);
const l1 = sql(`SELECT id FROM users WHERE username = 'leaf.001'`), l46 = sql(`SELECT id FROM users WHERE username = 'leaf.046'`);
sql(`WITH r AS (INSERT INTO relationships (id,source_user_id,target_user_id,relationship_type,direction,verification_status,permission_status,created_at) VALUES (gen_random_uuid(),'${l1}','${l46}','colleague','mutual','unverified','granted', now() - interval '30 days') RETURNING id)
     INSERT INTO relationship_confirmations (relationship_id,confirming_user_id,confirmation_status,confirmed_at) SELECT r.id, x, 'confirmed', now() - interval '20 days' FROM r, unnest(ARRAY['${l1}'::uuid, '${l46}'::uuid]) x;
     UPDATE relationships SET verification_status = 'confirmed', confirmed_at = now() - interval '20 days' WHERE source_user_id = '${l1}' AND target_user_id = '${l46}';`);

const cards = () => me.page.locator('#exTitle ~ .pcard, #exTitle ~ article, #exTitle ~ .person').count();
const names = () => me.page.locator('section[aria-labelledby=exTitle] .pc-go').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
await t.tab(me, 'Connections'); await me.page.click('button[data-do=exploreOpen]');
await me.page.waitForSelector('section[aria-labelledby=exTitle] .pc-go');
assert.equal((await names()).length, 20, 'first page is 20');
// Show more follows the cursor: 20, 40, 45 (leaf 046 is not a second-degree person of the hub list: it is reached through leaf 001)
await me.page.click('button[data-do=exploreMore]'); await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length === 40);
await me.page.click('button[data-do=exploreMore]'); await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length === 45);
let all = await names(); assert.equal(new Set(all).size, 45, 'no repeats'); assert.equal(await me.page.locator('button[data-do=exploreMore]').count(), 0, 'no Show more at the end');
await t.shot(me, 'explore-all');
// Who they know: one step further, and Back returns the earlier list with all its pages
await me.page.click('button[data-id="leaf.001"][data-do=exploreInto]'); await me.page.waitForFunction(() => /Connections of Leaf 001/.test(document.getElementById('exTitle').textContent));
await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length >= 1);
const further = await names(); assert.ok(further.includes('leaf.046') && !further.includes('leaf.002'), `3rd degree list: ${further}`);
assert.equal(await me.page.locator('button[data-do=exploreInto]').count(), 0, 'no further expansion past the third degree');
await me.page.click('button[data-do=exploreBack]'); await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length === 45);
assert.deepEqual(await names(), all, 'Back restores the same list in the same order');
// a failed page keeps what is shown and can be retried; the retry continues without repeating anyone
await me.page.click('button[data-do=exploreClose]'); await me.page.click('button[data-do=exploreOpen]'); await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length === 20);
await me.page.route('**/v1/network/explore*cursor=*', (r) => r.abort());
await me.page.click('button[data-do=exploreMore]'); await me.page.waitForSelector('section[aria-labelledby=exTitle] [role=alert]');
assert.equal((await names()).length, 20, 'the first page stays on screen');
await me.page.unroute('**/v1/network/explore*cursor=*');
await me.page.click('button[data-do=exploreRetry]'); await me.page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby=exTitle] .pc-go').length === 40);
all = await names(); assert.equal(new Set(all).size, 40, 'retry added the next page once');
await t.stop(); t.done('E2E explore');
