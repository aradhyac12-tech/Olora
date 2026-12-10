// Phase 2G: the browser-side contact scanner (web/contacts.js): region-aware phone normalisation, channel selection, duplicate and one-card merging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const src = readFileSync(fileURLToPath(new URL('../../../web/contacts.js', import.meta.url)), 'utf8');
const ctx: Record<string, unknown> = { crypto: { subtle: { digest: async () => new ArrayBuffer(32) } }, TextEncoder, setTimeout, Promise };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
// the browser loads phone-lib.js (the lockfile-pinned libphonenumber-js bundle) before contacts.js
vm.runInContext(readFileSync(fileURLToPath(new URL('../../../node_modules/libphonenumber-js/bundle/libphonenumber-max.js', import.meta.url)), 'utf8'), ctx);
vm.runInContext(src, ctx);
const S = ctx.OloraScan as any;
const plain = (x: unknown) => JSON.parse(JSON.stringify(x)); // the scanner runs in another realm: compare plain data

test('international numbers: + and 00 forms, spaces and punctuation, real calling codes only', () => {
  assert.equal(S.normPhone('+91 98765 43210'), '+919876543210');
  assert.equal(S.normPhone('0091-98765-43210'), '+919876543210');
  assert.equal(S.normPhone('+996 (555) 123-456'), '+996555123456');
  assert.equal(S.normPhone('+999123456789'), null, '999 is not a calling code');
  assert.equal(S.normPhone('+0123456789'), null);
  assert.equal(S.normPhone('+12'), null, 'too short');
  assert.equal(S.normPhone('+1234567890123456'), null, 'too long');
  assert.equal(S.normPhone('call me'), null);
});

test('national numbers need a region the person chose; none is guessed', () => {
  assert.equal(S.normPhone('098765 43210'), 'nocode');
  assert.equal(S.normPhone('098765 43210', 'IN'), '+919876543210');
  assert.equal(S.normPhone('(415) 555-2671', 'US'), '+14155552671');
  assert.equal(S.normPhone('1 415 555 2671', 'US'), '+14155552671');
  assert.equal(S.normPhone('07911 123456', 'GB'), '+447911123456');
  assert.equal(S.normPhone('12345', 'IN'), null, 'wrong length for the region');
  assert.equal(S.normPhone('919876543210', 'IN'), '+919876543210', 'read as national or as international it is the same number');
  assert.equal(S.normPhone('2015550123', 'US'), 'ambiguous', 'US +1 201… or Egypt +20 15…: two valid readings, left out, not guessed');
  assert.equal(S.normPhone('9876543210', 'ZZ'), 'nocode', 'an unknown region behaves like none');
});

test('collect(): channel selection, duplicates, statistics', () => {
  const contacts = [
    { emails: [{ address: 'Ana@Example.com' }, { address: 'ana@example.com' }], phones: [{ number: '098765 43210' }, { number: '+91 98765 43210' }] },
    { emails: [{ address: 'bad' }], phones: [{ number: '12' }] }, { emails: [], phones: [] },
  ];
  const both = S.collect(contacts, { phones: true, region: 'IN' });
  assert.deepEqual(plain([both.emails, both.phones]), [['ana@example.com'], ['+919876543210']]);
  assert.deepEqual(plain([both.stats.duplicates, both.stats.invalid, both.stats.noDetails, both.stats.contacts]), [2, 2, 1, 3]);
  const emailOnly = S.collect(contacts, { phones: false });
  assert.deepEqual([emailOnly.emails.length, emailOnly.phones.length], [1, 0]);
  const phoneOnly = S.collect(contacts, { phones: true, emails: false, region: 'IN' });
  assert.deepEqual([phoneOnly.emails.length, phoneOnly.phones.length], [0, 1]);
  const noRegion = S.collect(contacts, { phones: true });
  assert.equal(noRegion.stats.noCountry, 1, 'the national-format number is counted and left out');
});

test('run(): one person who matches by email in one chunk and phone in another is ONE result listing both', async () => {
  const items = [{ k: 'e', h: 'a' }, { k: 'p', h: 'b' }];
  const replies = [{ result: { people: [{ username: 'alice', matchedBy: ['email'] }] } }, { result: { people: [{ username: 'alice', matchedBy: ['phone'] }, { username: 'bob', via: 'phone' }] } }];
  const r = await S.run(items, async () => replies.shift(), { chunk: 1, pace: 0 });
  assert.equal(r.complete, true);
  assert.deepEqual(plain(r.people.map((p: any) => [p.username, [...p.matchedBy].sort()])), [['alice', ['email', 'phone']], ['bob', ['phone']]]);
});

test('run(): a failing chunk keeps what was found and what is left; stop is honoured', async () => {
  const items = [{ k: 'e', h: '1' }, { k: 'e', h: '2' }, { k: 'e', h: '3' }];
  let n = 0;
  const r = await S.run(items, async () => { if (++n === 2) throw { code: 'RATE_LIMITED' }; return { result: { people: [{ username: 'a' + n }] } }; }, { chunk: 1, pace: 0, retries: 0 });
  assert.equal(r.complete, false); assert.equal(r.people.length, 1); assert.equal(r.remaining.length, 2); assert.equal(r.error.code, 'RATE_LIMITED');
  const stopped = await S.run(items, async () => ({ result: { people: [] } }), { chunk: 1, pace: 0, shouldStop: () => true });
  assert.equal(stopped.error.code, 'CANCELLED'); assert.equal(stopped.remaining.length, 3);
});

test('region picker: every offered region has a name and a calling code (the label reads "Name (+code)")', () => {
  const R = S.REGIONS as Record<string, { name: string; cc: string }>;
  assert.ok(Object.keys(R).length >= 40);
  for (const [k, v] of Object.entries(R)) assert.ok(v.name && /^[0-9]{1,3}$/.test(v.cc), `${k}: ${JSON.stringify(v)}`);
  assert.equal(R.KG!.cc, '996'); assert.equal(R.IN!.cc, '91'); assert.equal(R.US!.cc, '1');
});
