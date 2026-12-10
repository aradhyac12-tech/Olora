// Keyed, versioned, indexed contact matching on real PostgreSQL: stored tokens are not plain hashes, rotation works, old keys retire, opt-ins are separate,
// changed or removed values stop matching, abuse ceilings hold, and nothing but the verified, opted-in, visible people is ever returned.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { FindingService, DAILY_HASHES, DAILY_MATCHES } from '../../src/discovery/finding.ts';
import { parseMatchKeys, tokenOf, normalizeEmail } from '../../src/discovery/matchTokens.ts';

after(closeDb);
const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const hmac = (n: number) => `${n}:${Buffer.alloc(32, n).toString('base64url')}`;

test('key parsing: development fallback only outside production; malformed or short keys are refused; first key is current', () => {
  assert.ok(parseMatchKeys(undefined, false).keys);
  assert.equal(parseMatchKeys(undefined, true).keys, null);
  assert.equal(parseMatchKeys('1:short', false).keys, null);
  assert.equal(parseMatchKeys(`${hmac(1)},${hmac(1)}`, false).keys, null, 'a repeated version');
  const k = parseMatchKeys(`${hmac(2)},${hmac(1)}`, true).keys!;
  assert.deepEqual([k.current.version, k.all.map((x) => x.version)], [2, [2, 1]]);
  assert.notDeepEqual(tokenOf(k.all[0]!, 'email', sha('a@b.co')), tokenOf(k.all[1]!, 'email', sha('a@b.co')), 'different keys, different tokens');
  assert.notDeepEqual(tokenOf(k.current, 'email', sha('a@b.co')), tokenOf(k.current, 'phone', sha('a@b.co')), 'channels are separated');
});

test('normalisation: Unicode forms, case, spaces and junk', () => {
  assert.equal(normalizeEmail('  Ana.Lopez@Example.COM '), 'ana.lopez@example.com');
  assert.equal(normalizeEmail('ＡＢＣ@example.com'), 'abc@example.com', 'full-width letters fold (NFKC)');
  for (const bad of ['', 'no-at', 'a@b', 'a b@c.co', 'a@@b.co', '@b.co', 'a@.co', 'x'.repeat(250) + '@b.co']) assert.equal(normalizeEmail(bad), null, bad);
});

test('stored tokens are keyed and indexed; a plain sha256 never appears in the table; deleting the member deletes them', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  for (const m of [me, a]) { await w.verifyContact(m); await w.expect(200, m, 'PUT', '/v1/finding', { byContacts: true }); }
  const rows = await q(`SELECT user_id, channel, key_version, encode(token,'hex') AS t FROM contact_match_tokens WHERE user_id = $1`, [a.id]);
  assert.equal(rows.length, 1); assert.equal(rows[0]!.channel, 'email');
  assert.notEqual(rows[0]!.t, sha(a.email.toLowerCase()), 'not the bare hash the phone sends');
  assert.equal(rows[0]!.t, Buffer.from(tokenOf(parseMatchKeys(undefined, false).keys!.current, 'email', sha(a.email.toLowerCase()))).toString('hex'), 'HMAC of the phone hash');
  const r = await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(a.email.toLowerCase())] });
  assert.deepEqual(r.result.people.map((p: any) => [p.username, p.via]), [[a.username, 'email']]);
  assert.equal(r.result.truncated, false);
  await q(`DELETE FROM users WHERE id = $1`, [a.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [a.id]), 0, 'tokens went with the account');
  assert.equal((await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(a.email.toLowerCase())] })).result.people.length, 0);
});

test('a changed email drops its tokens at once and matches nothing until it is verified again', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  await w.verifyContact(me); await w.expect(200, me, 'PUT', '/v1/finding', { byContacts: true });
  await w.verifyContact(a); await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: true });
  const ask = async (...e: string[]) => (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: e.map((x) => sha(x)) })).result.people.length;
  assert.equal(await ask(a.email), 1);
  await q(`UPDATE users SET email = 'other.address@example.test' WHERE id = $1`, [a.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [a.id]), 0, 'changing the email drops its tokens at once');
  assert.equal(await ask(a.email, 'other.address@example.test'), 0, 'the old address and the unverified new one both match nothing');
  await w.trust.finding.ensureTokens([a.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [a.id]), 0, 'nothing is created for an unverified address');
});

test('phone matching is a separate opt-in and uses only verified numbers', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice'), b = await w.member('Bob');
  const pa = '+919876543210', pb = '+996555123456';
  for (const [m, ph] of [[a, pa], [b, pb]] as const) await q(`INSERT INTO user_contacts (user_id, phone) VALUES ($1,$2)`, [m.id, ph]);
  await w.verifyContact(me);
  for (const m of [a, b]) await w.expect(200, m, 'PUT', '/v1/finding', { byPhone: true });
  await q(`UPDATE user_contacts SET verified_at = now() WHERE user_id = $1`, [a.id]); // only Alice verified her number
  await w.trust.finding.ensureTokens([a.id, b.id]);
  const ask = async () => (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [], phones: [sha(pa), sha(pb)] })).result.people.map((p: any) => p.username);
  // Scanning my OWN contacts needs no inbound opt-in of mine (Phase 2G): the same request that used to be refused with 403 now works, and finds Alice only.
  assert.deepEqual(await ask(), [a.username], 'unverified numbers never match; my own inbound settings are irrelevant');
  assert.equal(await num(`SELECT count(*)::int AS n FROM people_finding WHERE user_id = $1 AND (by_contacts OR by_phone)`, [me.id]), 0, 'scanning did not make me findable');
  await w.expect(200, a, 'PUT', '/v1/finding', { byPhone: false });
  assert.deepEqual(await ask(), [], 'opted out of phone matching');
  await w.expect(200, a, 'PUT', '/v1/finding', { byPhone: true, byContacts: false }); assert.deepEqual(await ask(), [a.username], 'email opt-out does not affect phone opt-in');
  await q(`DELETE FROM user_contacts WHERE user_id = $1`, [a.id]); assert.deepEqual(await ask(), [], 'removing the number removes the match at once');
});

test('rotation: both keys match while rotating; the new key is backfilled; dropping the old key retires its tokens', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  const old = new FindingService(w.p, parseMatchKeys(hmac(1), false).keys, undefined);
  for (const m of [me, a]) await w.verifyContact(m);
  await q(`INSERT INTO people_finding (user_id, by_contacts) VALUES ($1,true),($2,true) ON CONFLICT (user_id) DO UPDATE SET by_contacts = true`, [me.id, a.id]);
  await old.ensureTokens([me.id, a.id]);
  assert.deepEqual((await q(`SELECT DISTINCT key_version::int AS v FROM contact_match_tokens`)).map((r) => r.v), [1]);
  const rotating = new FindingService(w.p, parseMatchKeys(`${hmac(2)},${hmac(1)}`, false).keys, undefined);
  const hash = [sha(a.email.toLowerCase())];
  const res = await rotating.matchContacts(me.id, { emails: hash, phones: [] }); assert.ok(res.ok, JSON.stringify(res)); assert.equal(res.ok && res.value.people.length, 1, 'old tokens still match during rotation');
  const m = await rotating.maintain(); assert.ok(m.backfilled >= 2, 'new-version tokens were created');
  const done = new FindingService(w.p, parseMatchKeys(hmac(2), false).keys, undefined);
  const gone = await done.maintain(); assert.ok(gone.retired >= 2, 'tokens of the retired key were removed');
  assert.deepEqual((await q(`SELECT DISTINCT key_version::int AS v FROM contact_match_tokens`)).map((r) => r.v), [2]);
  const res2 = await done.matchContacts(me.id, { emails: hash, phones: [] }); assert.ok(res2.ok && res2.value.people.length === 1);
  const stale = await old.matchContacts(me.id, { emails: hash, phones: [] }); assert.ok(stale.ok && stale.value.people.length === 0, 'a server still holding only the retired key finds nothing');
});

test('no key configured: matching is refused, not silently weakened', { skip }, async () => {
  const w = await world({ contactKeys: null }); const me = await w.member('Maya');
  await w.refused(503, 'DELIVERY_UNAVAILABLE', me, 'PUT', '/v1/finding', { byContacts: true });
  await w.expect(200, me, 'PUT', '/v1/finding', { nearby: true }); // nearby does not depend on the key
});

test('abuse ceilings: unverified requesters, the daily value budget and the daily reveal budget', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  await w.expect(200, me, 'PUT', '/v1/finding', { byContacts: true });
  await w.refused(403, 'CONTACT_NOT_VERIFIED', me, 'POST', '/v1/finding/contacts', { hashes: [sha('x@y.co')] });
  await w.verifyContact(me);
  await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha('x@y.co')] });
  await q(`UPDATE contact_match_usage SET hashes = $2 WHERE user_id = $1`, [me.id, DAILY_HASHES]);
  await w.refused(429, 'RATE_LIMITED', me, 'POST', '/v1/finding/contacts', { hashes: [sha('x@y.co')] });
  await q(`UPDATE contact_match_usage SET hashes = 0, matched = $2 WHERE user_id = $1`, [me.id, DAILY_MATCHES]);
  await w.refused(429, 'RATE_LIMITED', me, 'POST', '/v1/finding/contacts', { hashes: [sha('x@y.co')] });
  assert.ok(a);
});

test('responses and logs carry no raw addresses, hashes or tokens', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice');
  for (const m of [me, a]) { await w.verifyContact(m); await w.expect(200, m, 'PUT', '/v1/finding', { byContacts: true }); }
  const hash = sha(a.email.toLowerCase());
  const r = await w.call(me, 'POST', '/v1/finding/contacts', { hashes: [hash, sha('nobody@example.test')] });
  const tok = Buffer.from(tokenOf(parseMatchKeys(undefined, false).keys!.current, 'email', hash)).toString('hex');
  for (const secret of [hash, tok, a.email, a.id]) assert.ok(!r.text.includes(secret), 'response leaks a value');
  const bad = await w.call(me, 'POST', '/v1/finding/contacts', { hashes: ['Not-A-Hash'] });
  assert.ok(!bad.text.includes('Not-A-Hash'), 'validation errors do not echo the submitted value');
});

test('shared verified phone: every eligible account sharing the number is found; each one must qualify on its own; channels stay separate', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya');
  const a = await w.member('Alice'), b = await w.member('Bob'), notOptedIn = await w.member('Nina'), hidden = await w.member('Hana', { discoverable: false }), blocked = await w.member('Blake'), unverified = await w.member('Uma');
  const phone = '+996700111222';
  for (const m of [a, b, notOptedIn, hidden, blocked, unverified]) await q(`INSERT INTO user_contacts (user_id, phone, verified_at) VALUES ($1,$2, $3)`, [m.id, phone, m === unverified ? null : new Date()]);
  for (const m of [a, b, hidden, blocked, unverified]) await w.expect(200, m, 'PUT', '/v1/finding', { byPhone: true });
  await w.trust.finding.ensureTokens([a.id, b.id, hidden.id, blocked.id, unverified.id, notOptedIn.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE channel = 'phone' AND user_id = ANY($1::uuid[])`, [[a.id, b.id, hidden.id, blocked.id]]), 4, 'a second member with the same number gets a token too');
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [unverified.id]), 0, 'an unverified number never gets one');
  await w.verifyContact(me); await w.expect(200, me, 'PUT', '/v1/finding', { byPhone: true });
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [me.id, blocked.id]);
  const ask = async () => (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [], phones: [sha(phone)] })).result.people.map((p: any) => [p.username, p.via]);
  assert.deepEqual((await ask()).sort(), [[a.username, 'phone'], [b.username, 'phone']].sort(), 'both Alice and Bob, nobody who is hidden, blocked, unverified or not opted in');
  assert.deepEqual(await ask(), await ask(), 'the answer is the same every time');
  // the same text sent as an email fingerprint is a different channel and finds nobody
  assert.deepEqual((await w.expect(200, me, 'PUT', '/v1/finding', { byContacts: true }), (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(phone)] })).result.people), []);
  // rotation still works for both
  const svc = new FindingService(w.p, parseMatchKeys(`${hmac(2)},${hmac(1)}`, true).keys!, undefined as any);
  await svc.ensureTokens([a.id, b.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE channel = 'phone' AND user_id = ANY($1::uuid[])`, [[a.id, b.id]]), 4, 'two key versions for each of two members');
});

test('daily reveal budget is exact: 298 left gives two, 299 gives one, 300 gives none, and a refused request spends nothing', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'); const people = [];
  for (let i = 0; i < 3; i++) { const m = await w.member(`P${i}`); await w.verifyContact(m); await w.expect(200, m, 'PUT', '/v1/finding', { byContacts: true }); people.push(m); }
  await w.verifyContact(me); await w.expect(200, me, 'PUT', '/v1/finding', { byContacts: true });
  const hashes = people.map((m) => sha(m.email.toLowerCase()));
  const ask = () => w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes });
  await ask(); // creates the usage row
  const set = (matched: number, hashesUsed = 0) => q(`UPDATE contact_match_usage SET matched = $2, hashes = $3 WHERE user_id = $1`, [me.id, matched, hashesUsed]);
  const used = async () => (await q(`SELECT matched, hashes FROM contact_match_usage WHERE user_id = $1`, [me.id]))[0]!;
  await set(DAILY_MATCHES - 2); let r = (await ask()).result; assert.equal(r.people.length, 2); assert.equal(r.truncated, true); assert.equal(Number((await used()).matched), DAILY_MATCHES);
  await set(DAILY_MATCHES - 1); r = (await ask()).result; assert.equal(r.people.length, 1, '299 used: only one more may be revealed'); assert.equal(Number((await used()).matched), DAILY_MATCHES);
  await set(DAILY_MATCHES); await w.refused(429, 'RATE_LIMITED', me, 'POST', '/v1/finding/contacts', { hashes }); assert.equal(Number((await used()).matched), DAILY_MATCHES, 'nothing added by a refusal');
  await set(0, DAILY_HASHES); await w.refused(429, 'RATE_LIMITED', me, 'POST', '/v1/finding/contacts', { hashes }); const u = await used(); assert.equal(Number(u.hashes), DAILY_HASHES, 'a refused request does not even spend its values'); assert.equal(Number(u.matched), 0);
  await set(DAILY_MATCHES - 3); r = (await ask()).result; assert.equal(r.people.length, 3); assert.equal(r.truncated, false, 'exactly what is left: complete, not truncated');
});

test('daily reveal budget under concurrency: parallel requests from one account never reveal more than what is left', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'); const hashes: string[] = [];
  for (let i = 0; i < 12; i++) { const m = await w.member(`C${i}`); await w.verifyContact(m); await w.expect(200, m, 'PUT', '/v1/finding', { byContacts: true }); hashes.push(sha(m.email.toLowerCase())); }
  await w.verifyContact(me); await w.expect(200, me, 'PUT', '/v1/finding', { byContacts: true });
  await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: hashes.slice(0, 1) });
  await q(`UPDATE contact_match_usage SET matched = $2 WHERE user_id = $1`, [me.id, DAILY_MATCHES - 5]);
  const out = await Promise.all(Array.from({ length: 6 }, () => w.call(me, 'POST', '/v1/finding/contacts', { hashes })));
  const revealed = out.filter((o: any) => o.status === 200).reduce((n: number, o: any) => n + o.json.result.people.length, 0);
  assert.equal(revealed, 5, 'exactly the five that were left, in total');
  assert.ok(out.every((o: any) => o.status === 200 || o.status === 429), 'the rest are refused cleanly');
  assert.equal(Number((await q(`SELECT matched FROM contact_match_usage WHERE user_id = $1`, [me.id]))[0]!.matched), DAILY_MATCHES);
});

// ---- Phase 2G: inbound (may others find me) and outbound (may I scan my contacts) are independent. NOT EXECUTED in the authoring sandbox (no PostgreSQL): run `npm run test:pgstore`.
test('outbound scanning works with every inbound setting; it never changes the requester inbound settings', { skip }, async () => {
  const w = await world(); const target = await w.member('Tara'); await w.verifyContact(target); await w.expect(200, target, 'PUT', '/v1/finding', { byContacts: true });
  const inboundCases = [{}, { byContacts: true }, { byPhone: true }, { byContacts: true, byPhone: true }, { byContacts: false, byPhone: false }];
  for (const [i, inbound] of inboundCases.entries()) {
    const me = await w.member(`Req${i}`); await w.verifyContact(me);
    if (Object.keys(inbound).length) await w.expect(200, me, 'PUT', '/v1/finding', inbound);
    const before = await q(`SELECT by_contacts, by_phone FROM people_finding WHERE user_id = $1`, [me.id]);
    const r = await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(target.email.toLowerCase())] });
    assert.deepEqual(r.result.people.map((p: any) => p.username), [target.username], `inbound ${JSON.stringify(inbound)}`);
    assert.deepEqual(await q(`SELECT by_contacts, by_phone FROM people_finding WHERE user_id = $1`, [me.id]), before, 'the request changed nothing about the requester');
  }
});

test('a requester who is not email-verified is refused whatever the inbound settings are', { skip }, async () => {
  const w = await world(); const me = await w.member('Unver');
  for (const inbound of [{}, { byContacts: true }]) { if (Object.keys(inbound).length) await w.expect(200, me, 'PUT', '/v1/finding', inbound); await w.refused(403, 'CONTACT_NOT_VERIFIED', me, 'POST', '/v1/finding/contacts', { hashes: [sha('x@y.co')] }); }
});

test('a target is never returned through a channel it has switched off, even before its tokens are cleaned up', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice'); await w.verifyContact(me); await w.verifyContact(a);
  await q(`INSERT INTO user_contacts (user_id, phone, verified_at) VALUES ($1,'+996555000111', now())`, [a.id]);
  await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: true, byPhone: true }); await w.trust.finding.ensureTokens([a.id]);
  const ask = async () => (await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(a.email.toLowerCase())], phones: [sha('+996555000111')] })).result.people.map((p: any) => [p.username, [...p.matchedBy].sort()]);
  assert.deepEqual(await ask(), [[a.username, ['email', 'phone']]], 'one card, both channels listed');
  // simulate stale tokens: flip the setting WITHOUT the service, so the old tokens are still in the table
  await q(`UPDATE people_finding SET by_phone = false WHERE user_id = $1`, [a.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = 'phone'`, [a.id]) > 0, true);
  assert.deepEqual(await ask(), [[a.username, ['email']]], 'the live opt-in is checked, stale tokens do not match');
});

test('opting out deletes exactly that channel\'s tokens in the same transaction and keeps the other channel', { skip }, async () => {
  const w = await world(); const a = await w.member('Alice'); await w.verifyContact(a);
  await q(`INSERT INTO user_contacts (user_id, phone, verified_at) VALUES ($1,'+996555000222', now())`, [a.id]);
  await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: true, byPhone: true }); await w.trust.finding.ensureTokens([a.id]);
  const n = (ch: string) => num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = $2`, [a.id, ch]);
  assert.deepEqual([await n('email'), await n('phone')], [1, 1]);
  await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: false }); assert.deepEqual([await n('email'), await n('phone')], [0, 1], 'email tokens gone, phone tokens kept');
  await w.expect(200, a, 'PUT', '/v1/finding', { byPhone: false }); assert.deepEqual([await n('email'), await n('phone')], [0, 0]);
  await w.trust.finding.ensureTokens([a.id]); assert.deepEqual([await n('email'), await n('phone')], [0, 0], 'ensureTokens cannot bring them back while both are off');
});

test('one person matching on both channels costs ONE reveal', { skip }, async () => {
  const w = await world(); const me = await w.member('Maya'), a = await w.member('Alice'); await w.verifyContact(me); await w.verifyContact(a);
  await q(`INSERT INTO user_contacts (user_id, phone, verified_at) VALUES ($1,'+996555000333', now())`, [a.id]);
  await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: true, byPhone: true }); await w.trust.finding.ensureTokens([a.id]);
  const r = await w.expect(200, me, 'POST', '/v1/finding/contacts', { hashes: [sha(a.email.toLowerCase())], phones: [sha('+996555000333')] });
  assert.equal(r.result.people.length, 1);
  assert.equal(Number((await q(`SELECT matched FROM contact_match_usage WHERE user_id = $1`, [me.id]))[0]!.matched), 1);
});

test('opt-out racing token creation: after both finish, no token exists for the switched-off channel (FOR SHARE vs FOR UPDATE)', { skip }, async () => {
  const w = await world(); const a = await w.member('Race'); await w.verifyContact(a);
  for (let i = 0; i < 20; i++) {
    await w.expect(200, a, 'PUT', '/v1/finding', { byContacts: true });
    await Promise.all([w.expect(200, a, 'PUT', '/v1/finding', { byContacts: false }), w.trust.finding.ensureTokens([a.id]), w.trust.finding.ensureTokens([a.id])]);
    const left = await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = 'email'`, [a.id]);
    const on = await num(`SELECT count(*)::int AS n FROM people_finding WHERE user_id = $1 AND by_contacts`, [a.id]);
    assert.equal(on, 0); assert.equal(left, 0, `round ${i}: a token survived the opt-out`);
  }
});


test('email-change race: a token rebuild that read the old verified email cannot recreate its token after the address changes', { skip }, async () => {
  const w = await world(); const target = await w.member('EmailRace'); await w.verifyContact(target);
  await w.expect(200, target, 'PUT', '/v1/finding', { byContacts: true });

  // Pause after ensureTokens has read the old email and verification state, but before it inserts the token.
  let selected!: () => void, resume!: () => void;
  const selectedPromise = new Promise<void>((r) => { selected = r; });
  const resumePromise = new Promise<void>((r) => { resume = r; });
  let paused = false;
  const wrapped = new Proxy(w.p, {
    get(obj, prop) {
      if (prop === 'query') return async (...args: any[]) => {
        const result = await obj.query(args[0], args[1]);
        if (!paused && typeof args[0] === 'string' && args[0].includes('FROM users u JOIN people_finding')) {
          paused = true; selected(); await resumePromise;
        }
        return result;
      };
      const value = Reflect.get(obj, prop, obj);
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  }) as typeof w.p;
  const service = new FindingService(wrapped, parseMatchKeys(undefined, false).keys);
  const rebuild = service.ensureTokens([target.id]);
  await selectedPromise;
  await q(`UPDATE users SET email = 'changed.after.read@example.test' WHERE id = $1`, [target.id]);
  resume();
  await rebuild;
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = 'email'`, [target.id]), 0,
    'the old verified address must not be reinserted after its email-change trigger deleted tokens');
});

// ---- Gate 4–6: deterministic interleavings (no sleeps for ordering: the second transaction is observed BLOCKED in pg_stat_activity before the first commits)
const blockedOnLock = async (pattern: string) => {
  for (let i = 0; i < 200; i++) {
    if (await num(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`, [`%${pattern}%`]) > 0) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};
const finder = async (w: any) => { const m = await w.member('Finder'); await w.verifyContact(m); return m; };
const matches = async (w: any, by: any, email: string) => { const r = await w.trust.finding.matchContacts(by.id, { emails: [sha(normalizeEmail(email)!)], phones: [] }); assert.ok(r.ok, JSON.stringify(r)); return r.value.people.length; };

test('verification revoked while a token is being created: the insert waits for the revocation and then creates nothing', { skip }, async () => {
  const w = await world(); const t = await w.member('Revoked'); await w.verifyContact(t); const f = await finder(w);
  await w.expect(200, t, 'PUT', '/v1/finding', { byContacts: true });
  assert.ok(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = 'email'`, [t.id]) >= 1, 'tokens exist before');
  assert.equal(await matches(w, f, t.email), 1, 'matched before the revocation');
  const saved = (await q(`SELECT * FROM contact_verifications WHERE user_id = $1 AND channel = 'email'`, [t.id]))[0]!;
  const c1 = await (w.p as any).connect();
  try {
    await c1.query('BEGIN');
    await c1.query(`DELETE FROM contact_verifications WHERE user_id = $1 AND channel = 'email'`, [t.id]); // its trigger deletes the tokens, uncommitted
    const rebuild = w.trust.finding.ensureTokens([t.id]);
    assert.ok(await blockedOnLock('INSERT INTO contact_match_tokens'), 'the token insert is observed waiting on the revocation');
    await c1.query('COMMIT');
    assert.equal(await rebuild, 0, 'nothing was created');
  } finally { c1.release(); }
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [t.id]), 0, 'no orphan token for a revoked verification');
  assert.equal(await matches(w, f, t.email), 0);
  await w.trust.finding.maintain();
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [t.id]), 0, 'upkeep does not backfill a revoked value');
  const cols = Object.keys(saved); // verified again (restored directly: a second code for the same address is rate-limited, which is its own tested behaviour)
  await q(`INSERT INTO contact_verifications (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`, cols.map((k) => (saved as any)[k]));
  await w.trust.finding.ensureTokens([t.id]);
  assert.equal(await matches(w, f, t.email), 1, 'verifying again restores matching');
});

test('account deactivated while a token is being created: the insert waits, re-checks and creates nothing; reactivation restores matching', { skip }, async () => {
  const w = await world(); const t = await w.member('Leaving'); await w.verifyContact(t); const f = await finder(w);
  await w.expect(200, t, 'PUT', '/v1/finding', { byContacts: true });
  await q(`DELETE FROM contact_match_tokens WHERE user_id = $1`, [t.id]); // test recreation, not leftovers
  const c1 = await (w.p as any).connect();
  try {
    await c1.query('BEGIN');
    await c1.query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [t.id]);
    const rebuild = w.trust.finding.ensureTokens([t.id]);
    assert.ok(await blockedOnLock('contact_match_tokens') || await blockedOnLock('FROM users u JOIN people_finding'), 'the rebuild is observed waiting on the deactivation');
    await c1.query('COMMIT');
    assert.equal(await rebuild, 0);
  } finally { c1.release(); }
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1`, [t.id]), 0, 'no token recreated for a deactivated account');
  assert.equal(await matches(w, f, t.email), 0);
  assert.equal((await w.trust.finding.maintain()).backfilled, 0, 'upkeep skips deactivated accounts');
  await q(`UPDATE users SET account_status = 'active' WHERE id = $1`, [t.id]);
  assert.ok((await w.trust.finding.maintain()).backfilled >= 1, 'upkeep backfills after reactivation');
  assert.equal(await matches(w, f, t.email), 1);
});

test('a number another account has confirmed cannot be saved, texted or sent to Telegram by a second account', { skip }, async () => {
  const w = await world(); const owner = await w.member('Owner'), second = await w.member('Second');
  await q(`INSERT INTO user_contacts (user_id, phone, verified_at) VALUES ($1,'+996700555111', now())`, [owner.id]);
  assert.equal((await w.call(second, 'PUT', '/v1/contact/phone', { phone: '+996700555111' })).status, 409, 'saving is refused with a clear conflict');
  await q(`INSERT INTO user_contacts (user_id, phone) VALUES ($1,'+996700555111')`, [second.id]); // a number saved before the owner confirmed it
  assert.equal((await w.call(second, 'POST', '/v1/contact/phone/code', {})).status === 409 || (await w.call(second, 'POST', '/v1/contact/phone/code', {})).status === 503, true, 'no code is issued (503 when no SMS provider is configured, 409 otherwise)');
  assert.equal((await w.call(second, 'PUT', '/v1/contact/phone', { phone: '+996700555222' })).status, 200, 'a different number is fine');
  assert.equal((await w.call(owner, 'PUT', '/v1/contact/phone', { phone: '+996700555111' })).status, 200, 'the owner can re-save their own number');
});
