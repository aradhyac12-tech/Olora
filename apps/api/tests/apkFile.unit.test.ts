// The app file that APKForge sends: only the owner's key counts, and every changed byte is noticed. Compared by hand with two real signed apps on 2026-12-28.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readApk } from '../src/admin/apkFile.ts';
import { FORGE_FILES } from '../src/admin/appRelease.ts';
import { Country } from './support/chipMaker.ts';
import { makeApk, signApk } from './support/apkMaker.mjs';
import { keepCode, keptCode, nativeCode, stamp } from '../../../scripts/app-version.mjs';
const mine = new Country('AA'), other = new Country('BB'), key = (c: Country) => readFileSync(join(c.dir, 'ca.key')), print = (c: Country) => createHash('sha256').update(c.cert).digest('hex').toUpperCase(); after(() => { mine.done(); other.done(); });
const plain = makeApk({ pack: 'com.heyolora.app', build: 29973669, version: '2026.12.28-44c47184' });

test('a file signed with the known key gives its package, build and version', async () => {
  assert.deepEqual(readApk(await signApk(plain, mine.cert, key(mine)), [print(mine)]), { ok: true, apk: { pack: 'com.heyolora.app', build: 29973669, version: '2026.12.28-44c47184', certificate: print(mine) } });
});
test('no signature, another key, a borrowed certificate, one changed byte or something extra in the signing block: refused', async () => {
  const good = await signApk(plain, mine.cert, key(mine)), why = (f: Buffer) => { const r = readApk(f, [print(mine)]); return r.ok ? 'ok' : r.why; };
  assert.equal(why(plain), 'not_signed'); assert.equal(why(await signApk(plain, other.cert, key(other))), 'other_signature'); assert.equal(why(await signApk(plain, mine.cert, key(other))), 'other_signature'); assert.equal(why(await signApk(plain, mine.cert, key(mine), { extra: true })), 'changed_after_signing');
  for (const at of [40, 500_000, good.length - 60]) { const f = Buffer.from(good); f[at]! ^= 1; assert.notEqual(why(f), 'ok', String(at)); }
  for (const f of [Buffer.alloc(0), Buffer.alloc(100), Buffer.concat([good, Buffer.from('x')]), good.subarray(0, 700_000)]) assert.notEqual(why(f), 'ok');
});
test('only finished builds of APKForge are fetched', () => {
  const t = '?token=' + 'a'.repeat(40), ok = 'https://zqibtjfjyvekouyhhezn.supabase.co/storage/v1/object/sign/build-artifacts/user-1/build-1.apk' + t; assert.ok(FORGE_FILES.test(ok)); assert.ok(FORGE_FILES.test(ok.replace('zqibtjfjyvekouyhhezn', 'wyemhakcjbbxqkiixdto')), 'the new storage');
  for (const bad of [ok.replace('zqibt', 'aaaaa'), ok.replace('https', 'http'), ok.replace('.co/', '.co.evil.test/'), ok.replace('build-artifacts', 'build-sources'), 'https://127.0.0.1/a.apk' + t, ok.replace('https://', 'https://x@'), ok + '&x=1#y']) assert.ok(!FORGE_FILES.test(bad), bad);
});
test('the upload form knows the same signing keys as the server and the website', () => {
  const keys = (JSON.parse(readFileSync(new URL('../../../android-signing.json', import.meta.url), 'utf8')) as { sha256: string[] }).sha256.map((x) => x.replace(/:/g, '')), form = /OWN_KEYS = \[([^\]]*)\]/.exec(readFileSync(new URL('../../../web/staff.js', import.meta.url), 'utf8'))![1]!;
  assert.ok(keys.length > 0 && keys.every((x) => /^[0-9A-F]{64}$/.test(x)) && new Set(keys).size === keys.length); assert.deepEqual([...form.matchAll(/'([0-9A-F]{64})'/g)].map((x) => x[1]), keys);
});
test('every build gets a higher number; the version names the day and the native part', () => {
  const g = 'defaultConfig {\n        versionCode 1\n        versionName "1.0"\n }', a = stamp(g, new Date('2026-12-28T01:09:00Z'), 'abcdef01'), b = stamp(a.text, new Date('2026-12-28T01:10:30Z'), 'abcdef01');
  assert.equal(a.version, '2026.12.28-abcdef01'); assert.ok(b.build > a.build && b.build < 2_000_000_000); assert.ok(b.text.includes(`versionCode ${b.build}`) && b.text.includes('versionName "2026.12.28-abcdef01"')); assert.throws(() => stamp('nothing', new Date(), 'x')); assert.match(nativeCode(), /^[0-9a-f]{8}$/); assert.equal(nativeCode(), nativeCode());
});
test('files changed while the app is being built do not change the code of the native part', () => {
  const dir = mkdtempSync(join(tmpdir(), 'olora-code-')); for (const f of ['package-lock.json', 'capacitor.config.json']) cpSync(new URL(`../../../${f}`, import.meta.url), join(dir, f)); const before = nativeCode(dir); keepCode(dir); writeFileSync(join(dir, 'capacitor.config.json'), '{"changed":true}');
  assert.notEqual(nativeCode(dir), before); assert.equal(keptCode(dir), before); writeFileSync(join(dir, 'capacitor.config.json'), '{"changed":false}'); keepCode(dir); assert.notEqual(keptCode(dir), before, 'a new build of changed source gets a new code'); rmSync(dir, { recursive: true });
});
