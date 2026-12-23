// Browser e2e: the simpler first use. A new member always has one clear next step, verification is one short list, a community is joined in one press,
// the question about notifications comes only once something is on its way, and the links in emails lead to the right place.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
await t.start();
const sql = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-t', '-A', '-c', q]).toString().trim();
const omar = await t.person('spomar'); await t.register(omar, 'Omar Khan', 'omar.simple');
for (const [n, l, j] of [['Bishkek Builders', 'Bishkek', 'open'], ['Osh Doctors', 'Osh', 'approval']]) sql(`insert into communities (name,type,location,description,join_method,status,created_by) select '${n}','local_community','${l}','People who help each other.','${j}','approved',id from users where username='omar.simple'`);
sql(`insert into community_members (community_id,user_id,role,status,joined_at) select id,created_by,'admin','active',now() from communities where name in ('Bishkek Builders','Osh Doctors')`);
const zara = await t.person('spzara'), P = zara.page; const ok = async (label) => { await P.waitForTimeout(500); assert.deepEqual(await P.evaluate(audit, true), [], label); await t.noSideScroll(zara, label); };
await t.register(zara, 'Zara New', 'zara.simple');

// one first step, no checklist, no question about notifications yet
await P.waitForSelector('.home-start'); assert.equal(await P.locator('.home-start button').count(), 2); assert.equal(await P.locator('[aria-label="Browser notifications"]').count(), 0, 'nothing is on its way: nothing to ask'); await ok('home');
await P.click('.home-start button:has-text("Find someone")'); await P.waitForSelector('#findForm'); assert.equal(await P.locator('main input[type=search], main input[type=text], main #un').count(), 1, 'one search box'); await ok('find people');

// the menu on a suggestion says three different things
await t.tab(zara, 'Home'); await P.locator('.pc-fb summary').first().click(); assert.deepEqual((await P.locator('.pc-fb[open] button').allInnerTexts()).map((x) => x.trim()), ['Not interested', 'I already know them', 'Block']);

// verification: a line per check, one opens at a time, one action inside
await t.trust(zara); await P.waitForSelector('.v-list'); await ok('verification'); await P.click('button.v-head[data-k=identity]'); assert.equal(await P.locator('.v-body').count(), 1); await ok('identity');
await P.click('.v-body button:has-text("Request an identity check")'); await P.waitForSelector('.v-row[data-v=identity] .pill:has-text("Under review")');
assert.ok(!/universit/i.test(await P.innerText('main')), 'a university is never part of verification');

// communities: join in one press; ask, then withdraw; the administrator sees how many wait
await t.tab(zara, 'Profile'); await P.click('button.rowlink:has-text("Communities")'); const card = (n) => P.locator(`article.comm:has-text("${n}")`);
await card('Bishkek Builders').locator('button:has-text("Join")').click(); await t.see(zara, 'You joined Bishkek Builders'); await card('Bishkek Builders').locator('.pill:has-text("Joined")').waitFor();
await card('Osh Doctors').locator('button:has-text("Ask to join")').click(); await card('Osh Doctors').locator('.pill:has-text("Pending")').waitFor(); await ok('communities');
await t.tab(omar, 'Profile'); await omar.page.click('button.rowlink:has-text("Communities")'); await omar.page.waitForSelector('button:has-text("Manage · 1 waiting")'); await omar.page.click('button:has-text("Manage · 1 waiting")'); await omar.page.waitForSelector('text=Zara New');
await card('Osh Doctors').locator('button:has-text("Withdraw request")').click(); await card('Osh Doctors').locator('button:has-text("Ask to join")').waitFor();
await P.fill('#cq', 'nothing like this'); await P.press('#cq', 'Enter'); await t.see(zara, 'No community matches');

// links in emails and notices
for (const [k, sel] of [['connections', 'nav.tabs button.tab.on:has-text("Connections")'], ['introductions', 'nav.tabs button.tab.on:has-text("Introduction")'], ['communities', '#commSearchForm'], ['nonsense', '.home-moment']]) { await P.goto(t.base + '/?open=' + k); await P.waitForSelector(sel); assert.ok(!P.url().includes('open='), 'the address is cleaned'); }
const key = sql(`insert into notification_prefs (user_id) select id from users where username='zara.simple' on conflict (user_id) do update set updated_at = now() returning email_key`);
await P.goto(t.base + '/?unsubscribe=' + key); await t.see(zara, 'Stop these emails?'); assert.equal(sql(`select email_updates from notification_prefs where email_key='${key}'`), 't', 'opening the link alone changes nothing: mail scanners open links'); await t.yes(zara); await t.see(zara, 'You will not get these emails any more');
assert.equal(sql(`select email_updates from notification_prefs where email_key='${key}'`), 'f');

// after asking someone, Olora offers to say when they answer; "Not now" is final
await t.requestConnection(zara, omar); await t.tab(zara, 'Introduction'); const ask = P.locator('[aria-label="Browser notifications"]');
if (await P.evaluate(() => 'PushManager' in window && Notification.permission === 'default')) { await ask.waitFor(); await ask.locator('button:has-text("Not now")').click(); await ask.waitFor({ state: 'detached' }); await P.reload(); await P.waitForSelector('.tabs'); await P.waitForTimeout(800); assert.equal(await ask.count(), 0, 'never asked twice'); }
assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); t.done('E2E simple');
