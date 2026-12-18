// The phone-side scanner (web/contacts.js), run for real in Node (it only needs the standard Web Crypto): normalisation, de-duplication, nothing silently dropped,
// resume after a failure, retry on a dropped connection, and the sizes the task named (0, 1, 1,000 and 10,000 contacts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const sandbox: any = { window: undefined, crypto: globalThis.crypto, TextEncoder, setTimeout, Promise, Object, String, Array };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
// the browser loads phone-lib.js (the lockfile-pinned libphonenumber-js bundle) before contacts.js
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('../../../node_modules/libphonenumber-js/bundle/libphonenumber-max.js', import.meta.url), 'utf8'), sandbox);
vm.runInContext(readFileSync(new URL('../../../web/contacts.js', import.meta.url), 'utf8'), sandbox);
const raw = sandbox.OloraScan, j = (x: unknown) => JSON.parse(JSON.stringify(x)); // plain objects: the script ran in its own realm
const S = { collect: (...a: unknown[]) => j(raw.collect(...a)), hashAll: async (l: string[]) => j(await raw.hashAll(l)), run: async (...a: unknown[]) => j(await raw.run(...a)) };
const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const contact = (n: number, extra: Record<string, unknown> = {}) => ({ emails: [{ address: `Person${n}@Example.com ` }], ...extra });

test('empty address book and a single contact', async () => {
  assert.deepEqual(S.collect([], { phones: true }).emails, []); assert.equal(S.collect([], {}).stats.contacts, 0);
  const one = S.collect([contact(1)], {}); assert.deepEqual(one.emails, ['person1@example.com']);
  assert.deepEqual(await S.hashAll(one.emails), [sha('person1@example.com')], 'the fingerprint is sha256 of the normalised address');
});

test('mixed case, spaces, Unicode forms, duplicates, invalid addresses, several addresses per contact, contacts with nothing usable', () => {
  const r = S.collect([
    { emails: [{ address: '  Ana@Example.COM' }, { address: 'ana@example.com' }, { address: 'ＡＮＡ@example.com' }, { address: 'not-an-address' }, { address: 'a b@c.co' }] },
    { emails: [{ address: 'second@work.example' }, { address: 'third@home.example' }] },
    { name: 'No details' }, { emails: [] }, null,
  ], {});
  assert.deepEqual(r.emails.sort(), ['ana@example.com', 'second@work.example', 'third@home.example']);
  assert.deepEqual([r.stats.invalid, r.stats.duplicates, r.stats.noDetails], [2, 2, 3]);
});

test('phones: only with the opt-in, only with a country code; the rest is counted, never guessed', () => {
  const book = [{ phones: [{ number: '+91 98765-43210' }, { number: '0091 98765 43210' }, { number: '0555 123 456' }, { number: 'abc' }, { number: '+996 (555) 123456' }] }];
  assert.deepEqual(S.collect(book, {}).phones, [], 'phone matching is off unless opted in');
  const r = S.collect(book, { phones: true });
  assert.deepEqual(r.phones.sort(), ['+919876543210', '+996555123456']);
  assert.deepEqual([r.stats.noCountry, r.stats.invalid, r.stats.duplicates], [1, 1, 1]);
});

const fake = (people: Record<string, string>, failOn = -1, code = 'NETWORK') => { let calls = 0; const seen: string[][] = [];
  return { seen, get calls() { return calls; }, post: async (body: any) => { const n = calls++; if (n === failOn) throw { code }; seen.push(body.hashes); return { result: { people: body.hashes.filter((h: string) => people[h]).map((h: string) => ({ username: people[h] })) } }; } }; };
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ k: 'e', h: sha(`p${i}@x.co`) }));

test('1,000 and 10,000 contacts: every value is checked, in requests of at most 100, none dropped, matches de-duplicated', async () => {
  for (const n of [1000, 10_000]) {
    const it = items(n); const f = fake({ [it[5]!.h]: 'five', [it[n - 1]!.h]: 'last' });
    const r = await S.run(it, f.post, { pace: 0 });
    assert.equal(r.complete, true); assert.equal(r.checked, n); assert.equal(f.calls, n / 100);
    assert.ok(f.seen.every((c) => c.length <= 100)); assert.equal(f.seen.flat().length, n);
    assert.deepEqual(r.people.map((p: any) => p.username).sort(), ['five', 'last']);
  }
});

test('a dropped connection is retried once and the scan carries on; a hard failure keeps the partial result and the exact remainder', async () => {
  const it = items(450); const flaky = fake({ [it[0]!.h]: 'first' }, 1);
  const ok = await S.run(it, flaky.post, { pace: 0, retryWait: 0 }); assert.equal(ok.complete, true, 'the retry succeeded'); assert.equal(flaky.calls, 6, '5 chunks plus one retry');
  let n = 0; const dead = async (b: any) => { if (n++ >= 2) throw { code: 'NETWORK' }; return { result: { people: b.hashes.map((h: string) => (h === it[10]!.h ? { username: 'ten' } : null)).filter(Boolean) } }; };
  const r = await S.run(it, dead, { pace: 0, retryWait: 0, retries: 1 });
  assert.equal(r.complete, false); assert.equal(r.checked, 200); assert.equal(r.remaining.length, 250); assert.deepEqual(r.people.map((p: any) => p.username), ['ten']);
  const g = fake({}); const again = await S.run(r.remaining, g.post, { pace: 0 }); assert.equal(again.complete, true, 'resuming finishes the rest');
  assert.deepEqual(g.seen.flat(), r.remaining.map((x: any) => x.h), 'exactly the remainder is sent, no repeats');
});

test('a server refusal (rate limit, not verified) stops cleanly without retrying', async () => {
  const f = fake({}, 0, 'RATE_LIMITED'); const r = await S.run(items(300), f.post, { pace: 0, retryWait: 0 });
  assert.equal(r.complete, false); assert.equal(f.calls, 1, 'no retry on a refusal'); assert.equal(r.remaining.length, 300); assert.equal(r.error.code, 'RATE_LIMITED');
});

test('phones travel in their own field and never mixed into the email list', async () => {
  const bodies: any[] = []; await S.run([{ k: 'e', h: sha('a@b.co') }, { k: 'p', h: sha('+919876543210') }], async (b: any) => { bodies.push(b); return { result: { people: [] } }; }, { pace: 0 });
  assert.deepEqual(j(bodies), [{ hashes: [sha('a@b.co')], phones: [sha('+919876543210')] }]);
});

test('1,001 contacts need 11 requests, the last with exactly one value, and nothing is dropped', async () => {
  const it = items(1001); const f = fake({ [it[1000]!.h]: 'edge' });
  const r = await S.run(it, f.post, { pace: 0 });
  assert.equal(r.complete, true); assert.equal(f.calls, 11); assert.equal(f.seen[10]!.length, 1); assert.deepEqual(r.people.map((p: any) => p.username), ['edge']);
});

test('stopping part-way keeps what was found and the exact remainder, and resuming finishes the rest', async () => {
  const it = items(450); let sent = 0; const f = fake({ [it[3]!.h]: 'early' });
  const post = async (b: any) => { sent++; return f.post(b); };
  const r = await S.run(it, post, { pace: 0, shouldStop: () => sent >= 2 });
  assert.equal(r.complete, false); assert.equal(r.error.code, 'CANCELLED'); assert.equal(r.checked, 200); assert.equal(r.remaining.length, 250); assert.deepEqual(r.people.map((p: any) => p.username), ['early']);
  const g = fake({}); const again = await S.run(r.remaining, g.post, { pace: 0 }); assert.equal(again.complete, true);
  assert.deepEqual(g.seen.flat(), r.remaining.map((x: any) => x.h));
});

test('national-format numbers: read with the region taken from the person\'s own number (KG, IN), skipped when no region is known, and a wrong region never invents a match', () => {
  const book = [{ phones: [{ number: '0700 123 456' }, { number: '+91 98765 43210' }] }, { phones: [{ number: '0700123456' }] }];
  const kg = S.collect(book, { phones: true, emails: false, region: 'KG' });
  assert.deepEqual(kg.phones.sort(), ['+996700123456', '+919876543210'].sort(), 'a Kyrgyz region reads the national numbers; the international one is kept; the duplicate is removed');
  assert.equal(kg.stats.duplicates, 1);
  const none = S.collect(book, { phones: true, emails: false });
  assert.deepEqual(none.phones, ['+919876543210'], 'with no region the national numbers are skipped, never guessed');
  assert.equal(none.stats.noCountry, 2);
  const inn = S.collect([{ phones: [{ number: '98765 43210' }] }], { phones: true, emails: false, region: 'IN' });
  assert.deepEqual(inn.phones, ['+919876543210']);
});
