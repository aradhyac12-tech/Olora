// Runs by itself after "cap sync" (package.json, capacitor:sync:after), also in APKForge. Gives the Android app a build number that always goes up, and a version that says what it is:
//   build    minutes since 1970, so a later build is always higher
//   version  2026.12.28-1a2b3c4d: the day, and a code for the native part. Same code = nothing changed that needs a new app file (web/update.js).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));

export function nativeCode(dir = root) {
  const h = createHash('sha256'), add = (p) => { const f = join(dir, p); if (!existsSync(f)) return; if (statSync(f).isDirectory()) { for (const n of readdirSync(f).sort()) if (n !== 'node_modules' && n !== 'build') add(`${p}/${n}`); return; } h.update(`${p}\0`).update(readFileSync(f)); };
  for (const p of ['plugins', 'android-config', 'android-signing.json', 'capacitor.config.json', 'resources', 'assets']) add(p);
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')).packages ?? {}; for (const n of Object.keys(lock).filter((x) => /^node_modules\/@(capacitor|capgo|capacitor-community)\//.test(x)).sort()) h.update(`${n}@${lock[n].version}\0`);
  return h.digest('hex').slice(0, 8);
}
const NOTE = '.native-code';
/** Written by the web build, from the untouched source: the machine that builds the app changes files later (seen in APKForge on 2026-12-28), and the code must not change with them. */
export function keepCode(dir = root) { writeFileSync(join(dir, NOTE), nativeCode(dir)); }
export function keptCode(dir = root) { const f = join(dir, NOTE), v = existsSync(f) ? readFileSync(f, 'utf8').trim() : ''; return /^[0-9a-f]{8}$/.test(v) ? v : nativeCode(dir); }
export function stamp(gradle, now, code) {
  const build = Math.floor(now.getTime() / 60000), version = `${now.toISOString().slice(0, 10).split('-').map(Number).join('.')}-${code}`; let n = 0;
  const text = gradle.replace(/versionCode\s+\d+/, () => (n++, `versionCode ${build}`)).replace(/versionName\s+"[^"]*"/, () => (n++, `versionName "${version}"`)); if (n !== 2) throw new Error('android/app/build.gradle has no versionCode and versionName'); return { text, build, version };
}
if (process.argv[1] === fileURLToPath(import.meta.url) && (process.env.CAPACITOR_PLATFORM_NAME ?? 'android') === 'android') {
  const file = join(root, 'android/app/build.gradle'); if (existsSync(file)) { const s = stamp(readFileSync(file, 'utf8'), new Date(), keptCode()); writeFileSync(file, s.text); console.log(`Olora app ${s.version}, build ${s.build}`); }
}
