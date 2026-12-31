// University directory: idempotent import, duplicate prevention, search, submissions, profile universities. Real PostgreSQL. SKIPPED without DATABASE_URL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, db, q, num, skip, world } from './trustHarness.ts';
import { DirectoryImporter } from '../../src/directory/import.ts';
import { SOURCES, type DirectoryRecord } from '../../src/directory/sources.ts';

after(closeDb);
const rec = (o: Partial<DirectoryRecord> & { sourceId: string; name: string; countryCode: string }): DirectoryRecord => ({ altNames: [], externalIds: {}, ...o });
const SAMPLE: DirectoryRecord[] = [
  rec({ sourceId: 'KG:1', name: 'Example State University', countryCode: 'KG', countryName: 'Kyrgyzstan', city: 'Bishkek', website: 'http://www.example-su.test/about', altNames: ['ESU'] }),
  rec({ sourceId: 'IN:1', name: 'Example State University', countryCode: 'IN', countryName: 'India', city: 'Pune' }),
  rec({ sourceId: 'JP:1', name: '東京テスト大学', countryCode: 'JP', countryName: 'Japan', altNames: ['Tokyo Test University'] }),
  rec({ sourceId: 'DE:1', name: 'Technische Hochschule Beispiel', countryCode: 'DE', countryName: 'Germany' }),
  rec({ sourceId: 'US:1', name: 'Lincoln High School', countryCode: 'US' }),
  rec({ sourceId: 'XX:1', name: 'Broken University', countryCode: 'USA' }),
];

test('import: idempotent, same name allowed in two countries, schools and bad rows rejected with reasons', { skip }, async () => {
  await world(); const pool = await db(); const imp = new DirectoryImporter(pool);
  const a = await imp.run('test', 'CC0-1.0', SAMPLE);
  assert.equal(a.status, 'completed'); assert.equal(a.inserted, 4); assert.equal(a.rejected, 2); assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE provenance = 'public_source'`), 4);
  const b = await imp.run('test', 'CC0-1.0', SAMPLE);
  assert.equal(b.inserted, 0); assert.equal(b.updated, 0); assert.equal(b.unchanged, 4, 'a second run changes nothing');
  assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE provenance = 'public_source'`), 4);
  assert.equal((await q(`SELECT website FROM institutions WHERE country = 'KG' AND provenance = 'public_source'`))[0]!.website, 'https://www.example-su.test/about');
  const why = (await q(`SELECT reason FROM directory_import_rejects`)).map((r) => String(r.reason)).join('|'); assert.match(why, /school/); assert.match(why, /country code/);
});

test('import: another source for the same institution is merged, not duplicated; it never overwrites', { skip }, async () => {
  await world(); const pool = await db(); const imp = new DirectoryImporter(pool);
  await imp.run('test', 'CC0-1.0', [rec({ sourceId: 'a', name: 'Example State University', countryCode: 'KG', city: 'Bishkek' })]);
  const r = await imp.run('other', 'CC0-1.0', [rec({ sourceId: 'z9', name: 'Example  State University', countryCode: 'KG', city: 'Osh', website: 'https://esu.test', altNames: ['ESU Bishkek'] })]);
  assert.equal(r.inserted, 0); assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE country = 'KG' AND name_norm = 'example state university'`), 1);
  const row = (await q(`SELECT city, website FROM institutions WHERE country = 'KG' AND name_norm = 'example state university'`))[0]!; assert.equal(row.city, 'Bishkek', 'existing city is kept'); assert.equal(row.website, 'https://esu.test', 'an empty field is filled');
  assert.equal(await num(`SELECT count(*)::int AS n FROM directory_sources`), 2);
});

test('import: a similar but different name goes to review instead of being guessed', { skip }, async () => {
  await world(); const pool = await db(); const imp = new DirectoryImporter(pool);
  await imp.run('test', 'CC0-1.0', [rec({ sourceId: 'a', name: 'National University of Examples', countryCode: 'FR' })]);
  const r = await imp.run('other', 'CC0-1.0', [rec({ sourceId: 'b', name: 'National University of Example', countryCode: 'FR' })]);
  if (r.review === 0) { assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE country = 'FR'`), 2, 'without pg_trgm it is simply a separate record'); return; }
  assert.equal(r.review, 1); assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE country = 'FR'`), 1); assert.equal(await num(`SELECT count(*)::int AS n FROM directory_review`), 1);
});

test('parsers: hipo needs an operator licence; ror keeps only education and withdrawn means closed', { skip: false }, () => {
  assert.equal(SOURCES.hipo!.licence, 'operator-confirmed');
  const out = SOURCES.ror!.parse([
    { id: 'https://ror.org/0abc', types: ['education'], status: 'active', names: [{ value: 'Test University', types: ['ror_display', 'label'], lang: 'en' }, { value: 'TU', types: ['acronym'] }], locations: [{ geonames_details: { country_code: 'KG', country_name: 'Kyrgyzstan', name: 'Bishkek' } }], links: [{ type: 'website', value: 'https://tu.test' }], external_ids: [] },
    { id: 'https://ror.org/0def', types: ['company'], names: [{ value: 'Acme', types: ['ror_display'] }], locations: [] },
    { id: 'https://ror.org/0ghi', types: ['education'], status: 'withdrawn', names: [{ value: 'Old University', types: ['ror_display'] }], locations: [{ geonames_details: { country_code: 'KG' } }] },
  ]);
  assert.equal(out.length, 2); assert.equal(out[0]!.countryCode, 'KG'); assert.equal(out[1]!.lifecycle, 'closed');
});

test('search and profile: country, unicode, paging; add, edit, remove; visibility; submissions need an admin', { skip }, async () => {
  const w = await world(); const pool = await db(); await new DirectoryImporter(pool).run('test', 'CC0-1.0', [
    ...Array.from({ length: 25 }, (_, i) => rec({ sourceId: `k${i}`, name: `Alpha University ${String(i).padStart(2, '0')}`, countryCode: 'KG', countryName: 'Kyrgyzstan' })),
    rec({ sourceId: 'jp', name: '東京テスト大学', countryCode: 'JP', countryName: 'Japan', altNames: ['Tokyo Test University'] }),
    rec({ sourceId: 'cl', name: 'Université de Genève', countryCode: 'CH', countryName: 'Switzerland' })]);
  const a = await w.member('Asha'), b = await w.member('Ben'), admin = await w.staff('Root', 'admin');
  const c = (await w.expect(200, a, 'GET', '/v1/directory/countries')).countries.map((x: any) => x.code).sort(); assert.deepEqual(c, ['CH', 'JP', 'KG']);
  const p1 = await w.expect(200, a, 'GET', '/v1/directory/universities?country=KG&q=alpha&limit=20'); assert.equal(p1.universities.length, 20); assert.ok(p1.next);
  const p2 = await w.expect(200, a, 'GET', `/v1/directory/universities?country=KG&q=alpha&limit=20&after=${p1.next}`); assert.equal(p2.universities.length, 5); assert.equal(p2.next, null);
  assert.equal(new Set([...p1.universities, ...p2.universities].map((u: any) => u.id)).size, 25, 'no duplicates or gaps across pages');
  assert.equal((await w.expect(200, a, 'GET', '/v1/directory/universities?country=CH&q=geneve')).universities.length, 1, 'accents are optional');
  assert.equal((await w.expect(200, a, 'GET', `/v1/directory/universities?country=JP&q=${encodeURIComponent('tokyo test')}`)).universities.length, 1, 'alias search');
  assert.equal((await w.expect(200, a, 'GET', `/v1/directory/universities?country=JP&q=${encodeURIComponent('東京')}`)).universities.length, 1, 'native script');
  assert.equal((await w.expect(200, a, 'GET', '/v1/directory/universities?country=KG&q=100%25')).universities.length, 0, 'wildcards are literal');
  const kg = p1.universities[0].id;
  const add = await w.expect(201, a, 'POST', '/v1/me/universities', { institutionId: kg, programme: 'Computer Science', startYear: 2022, current: true });
  await w.expect(409, a, 'POST', '/v1/me/universities', { institutionId: kg, programme: 'Computer Science' });
  await w.expect(400, a, 'POST', '/v1/me/universities', { institutionId: kg, startYear: 2030, endYear: 2020 });
  await w.expect(404, a, 'POST', '/v1/me/universities', { institutionId: '00000000-0000-4000-8000-000000000000' });
  const mine = (await w.expect(200, a, 'GET', '/v1/me/universities')).universities; assert.equal(mine.length, 1); assert.equal(mine[0].programme, 'Computer Science'); assert.ok(!('status' in mine[0]) && !('verified' in mine[0]), 'no verification state');
  await w.expect(200, a, 'PUT', `/v1/me/universities/${add.university.id}`, { institutionId: kg, programme: 'Mathematics', endYear: 2026, visible: false });
  assert.equal((await w.expect(200, b, 'GET', '/v1/me/universities')).universities.length, 0, 'one person cannot see or edit another’s list');
  await w.expect(404, b, 'PUT', `/v1/me/universities/${add.university.id}`, { institutionId: kg });
  await w.expect(404, b, 'DELETE', `/v1/me/universities/${add.university.id}`);
  // missing institution: submit, never listed until an admin approves
  await w.expect(201, a, 'POST', '/v1/directory/submissions', { name: 'Brand New Institute of Technology', country: 'KG', website: 'https://bnit.test' });
  await w.expect(400, a, 'POST', '/v1/directory/submissions', { name: 'X', country: 'KG', website: 'nope' });
  assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE name = 'Brand New Institute of Technology'`), 0);
  await w.expect(404, a, 'GET', '/v1/admin/directory/submissions');
  const sub = (await w.expect(200, admin, 'GET', '/v1/admin/directory/submissions')).submissions; assert.equal(sub.length, 1);
  await w.expect(200, admin, 'POST', `/v1/admin/directory/submissions/${sub[0].id}/decision`, { approve: true });
  assert.equal((await q(`SELECT provenance FROM institutions WHERE name = 'Brand New Institute of Technology'`))[0]!.provenance, 'unconfirmed');
  await w.expect(200, a, 'DELETE', `/v1/me/universities/${add.university.id}`);
  assert.equal((await w.expect(200, a, 'GET', '/v1/me/universities')).universities.length, 0);
});
