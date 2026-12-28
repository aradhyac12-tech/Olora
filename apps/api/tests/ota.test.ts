// Over-the-air updates: what the website publishes, and that it covers every native plugin the app relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateRawSync, crc32 } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-ignore — plain JavaScript build script
import { zip, contentVersion, writeBuildInfo, publishBundle, NEEDS, OPTIONAL } from '../../../scripts/ota.mjs';

const root = new URL('../../../', import.meta.url).pathname;
function unzip(bytes: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = bytes.length - 22; assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    const size = bytes.readUInt32LE(at + 20), n = bytes.readUInt16LE(at + 28), local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + n).toString('utf8');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = inflateRawSync(bytes.subarray(start, start + size));
    assert.equal(crc32(data) >>> 0, bytes.readUInt32LE(at + 16), name);
    files.set(name, data); at += 46 + n;
  }
  return files;
}
function folder() { const d = mkdtempSync(join(tmpdir(), 'ota-')); mkdirSync(join(d, 'fonts')); writeFileSync(join(d, 'index.html'), '<p>one</p>'); writeFileSync(join(d, 'fonts/a.bin'), Buffer.from([0, 1, 2, 255])); writeFileSync(join(d, 'sw.js'), 'worker'); return d; }

test('ota: the archive is readable and byte-for-byte repeatable', () => {
  const entries = [{ name: 'a.txt', data: Buffer.from('hello '.repeat(100)) }, { name: 'd/empty', data: Buffer.alloc(0) }];
  const out = zip(entries);
  assert.deepEqual([...unzip(out)].map(([n, d]) => [n, d.toString()]), entries.map((e) => [e.name, e.data.toString()]));
  assert.ok(out.equals(zip(entries)));
});

test('ota: the version follows the files, not the time of building', () => {
  const d = folder();
  try {
    const first = writeBuildInfo(d, new Date('2026-01-01T00:00:00Z')), again = writeBuildInfo(d, new Date('2026-02-01T00:00:00Z'));
    assert.match(first.version, /^[0-9a-f]{16}$/); assert.equal(again.version, first.version); assert.notEqual(again.builtAt, first.builtAt);
    writeFileSync(join(d, 'sw.js'), 'another worker'); assert.equal(contentVersion(d), first.version);
    writeFileSync(join(d, 'index.html'), '<p>two</p>'); assert.notEqual(contentVersion(d), first.version);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('ota: the manifest describes the bundle it points to', () => {
  const d = folder();
  try {
    const build = writeBuildInfo(d), m = publishBundle(d, build, { apkUrl: 'https://example.com/olora.apk' });
    const bytes = readFileSync(join(d, 'ota', m.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), m.sha256);
    assert.deepEqual(JSON.parse(readFileSync(join(d, 'ota/manifest.json'), 'utf8')), m);
    assert.deepEqual([...unzip(bytes).keys()], ['build.js', 'fonts/a.bin', 'index.html']);
    assert.equal(publishBundle(d, build).sha256, m.sha256, 'publishing again does not put the bundle inside the bundle');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('ota: every native plugin the app declares is listed as needed, and the app config keeps updates self-hosted', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const plugins: Record<string, string> = { '@capacitor/app': 'App', '@capacitor/push-notifications': 'PushNotifications', '@capacitor/browser': 'Browser', '@capacitor/haptics': 'Haptics', '@capgo/capacitor-updater': 'CapacitorUpdater', 'olora-contacts': 'OloraContacts', 'olora-touch': 'OloraTouch', 'olora-chip': 'OloraChip', 'olora-gallery': 'OloraGallery', 'olora-tap': 'OloraTap', 'olora-location': 'OloraLocation', 'olora-notify': 'OloraNotify', 'olora-installer': 'OloraInstaller', '@capacitor-community/contacts': 'Contacts', 'olora-passkey': 'OloraPasskey', 'olora-health': 'OloraHealth' };
  // libphonenumber-js is plain JavaScript bundled into the web build (phone-lib.js), not a native plugin, so it needs no entry in NEEDS/OPTIONAL
  const declared = Object.keys(pkg.dependencies).filter((n) => !['@capacitor/core', '@capacitor/android', 'libphonenumber-js'].includes(n));
  for (const name of declared) assert.ok(plugins[name] && [...NEEDS, ...OPTIONAL].includes(plugins[name]!), `${name}: add it to NEEDS (or OPTIONAL, if the app works without it) in scripts/ota.mjs`);
  for (const name of NEEDS) assert.ok(declared.some((d) => plugins[d] === name), `${name} is required but package.json does not declare it`);
  const c = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  const u = c.plugins.CapacitorUpdater;
  assert.equal(c.webDir, 'dist'); assert.equal(u.autoUpdate, false);
  assert.deepEqual([u.statsUrl, u.updateUrl, u.channelUrl], ['', '', ''], 'nothing is reported to or fetched from a third party');
});

test('ota: only the website build publishes updates, and the built page loads the updater', () => {
  const run = (env: Record<string, string>) => execFileSync('node', ['scripts/build-web.mjs'], { cwd: root, env: { ...process.env, VERCEL: '', OTA_PUBLISH: '', ANDROID_APK_URL: '', ...env }, stdio: 'pipe' });
  run({});
  assert.ok(!existsSync(join(root, 'dist/ota')));
  const home = readFileSync(join(root, 'dist/index.html'), 'utf8'); assert.match(home, /<p class="get-app" data-apk hidden><a class="button" href="https:\/\/[^"]+\/v1\/app\/download"/); // hidden until an administrator has published an app file
  run({ VERCEL: '1', ANDROID_APK_URL: 'https://example.com/olora.apk' });
  const m = JSON.parse(readFileSync(join(root, 'dist/ota/manifest.json'), 'utf8'));
  const files = unzip(readFileSync(join(root, 'dist/ota', m.url)));
  for (const f of ['index.html', 'app.js', 'update.js', 'orb.js', 'config.js', 'build.js', 'styles.css']) assert.ok(files.has(f), f);
  assert.match(files.get('build.js')!.toString(), new RegExp(m.version));
  assert.match(files.get('config.js')!.toString(), /"otaUrl":"https:\/\/heyolora\.com\/ota\/manifest\.json"/);
  assert.ok(readFileSync(join(root, 'dist/index.html'), 'utf8').includes('href="https://example.com/olora.apk"'));
  run({});
});
