// Over-the-air updates for the Android app. The website publishes its own files as a bundle; installed apps download it.
//   dist/build.js            which build these files are (inside the app and inside every bundle)
//   dist/ota/manifest.json   what is newest: version, build time, where the bundle is, its SHA-256, which native plugins it needs
//   dist/ota/<version>.zip   the web files
// The app side is web/update.js. Native code is never changed this way: a bundle that needs a plugin the installed APK
// does not have is not downloaded, and the person is offered the new APK instead.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateRawSync, crc32 } from 'node:zlib';
import { join } from 'node:path';

/** Native plugins the web code calls. Add to this list when a new one is used: older APKs are then asked to reinstall. */
export const NEEDS = ['App', 'Browser', 'CapacitorUpdater', 'Haptics'];
/** Plugins the web code uses when present and does without otherwise (haptic() in web/app.js falls back to Haptics; web/signin.js hides passkeys without OloraPasskey). */
export const OPTIONAL = ['OloraTouch', 'OloraHealth', 'OloraTap', 'OloraPasskey', 'OloraLocation', 'OloraNotify', 'OloraInstaller', 'OloraChip', 'OloraGallery', 'PushNotifications', 'Contacts', 'OloraContacts'];
/** Pages and pictures only the website serves (invitation pages, link previews, emails). */
const WEBSITE = new Set(['mail-thread.gif', 'link-card.jpg', 'code.html', 'code.js', 'invite.css', 'invite.js']);
/** Not part of the app's files: the offline worker is for the website, and these two describe the build itself. */
const OUTSIDE = (name) => name === 'sw.js' || name === 'build.js' || name.startsWith('ota/') || name.startsWith('.well-known/') || WEBSITE.has(name) || name.endsWith('.apk');

export function listFiles(dir, prefix = '') {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(dir, `${prefix}${e.name}/`) : [`${prefix}${e.name}`])).sort();
}

/** The same files always give the same version, so rebuilding unchanged code does not make apps download it again. */
export function contentVersion(dir) {
  const hash = createHash('sha256');
  for (const name of listFiles(dir).filter((n) => !OUTSIDE(n))) { const data = readFileSync(join(dir, name)); hash.update(`${name}\0${data.length}\0`).update(data); }
  return hash.digest('hex').slice(0, 16);
}

export function writeBuildInfo(dir, now = new Date()) {
  const build = { version: contentVersion(dir), builtAt: now.toISOString() };
  writeFileSync(join(dir, 'build.js'), `window.APP_BUILD = ${JSON.stringify(build)};\n`);
  return build;
}

/** A plain ZIP (deflate), so that building needs no extra dependency. */
export function zip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const file = Buffer.from(name, 'utf8'), packed = deflateRawSync(data, { level: 9 }), crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x0021, 12); // a fixed date: 1 January 1980
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(file.length, 26);
    parts.push(local, file, packed);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); local.copy(head, 6, 4, 30); head.writeUInt32LE(offset, 42);
    central.push(head, file);
    offset += local.length + file.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** One short, plain sentence about what changed, from OTA_NOTES at build time. Optional; shown in the update prompt. */
const cleanNotes = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '');
/** A short fingerprint per web file, so a running app can tell which parts changed and say so in plain words (no hand-written release notes needed). */
function fingerprints(dir) {
  const out = {};
  for (const n of listFiles(dir)) if (n.endsWith('.js') || n.endsWith('.css') || n.endsWith('.html')) { if (n === 'build.js' || n === 'sw.js' || n.startsWith('ota/')) continue; out[n] = createHash('sha256').update(readFileSync(join(dir, n))).digest('hex').slice(0, 10); }
  return out;
}
const intEnv = (v) => { const n = Number.parseInt(String(v ?? ''), 10); return Number.isFinite(n) && n >= 0 ? n : 0; };
export function publishBundle(dir, build, { apkUrl = null, notes = process.env.OTA_NOTES, minApkBuild = process.env.MIN_APK_BUILD, latestApkBuild = process.env.LATEST_APK_BUILD } = {}) {
  const bytes = zip(listFiles(dir).filter((n) => n === 'build.js' || !OUTSIDE(n)).map((name) => ({ name, data: readFileSync(join(dir, name)) })));
  mkdirSync(join(dir, 'ota'), { recursive: true });
  writeFileSync(join(dir, 'ota', `${build.version}.zip`), bytes);
  const manifest = { schema: 1, version: build.version, builtAt: build.builtAt, url: `${build.version}.zip`, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, needs: NEEDS, apkUrl, notes: cleanNotes(notes), files: fingerprints(dir), minApkBuild: intEnv(minApkBuild), latestApkBuild: intEnv(latestApkBuild) };
  writeFileSync(join(dir, 'ota', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
