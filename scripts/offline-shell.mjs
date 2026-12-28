// Fills in dist/sw.js: the files kept for offline launch, and a version derived from their contents, so any change replaces them.
// Usage: node scripts/offline-shell.mjs <dir>   (the build does this itself; the browser tests use it on their copy of ./web)
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHELL = ['index.html', 'config.js', 'build.js', 'boot.js', 'load.js', 'health.js', 'app.js', 'signin.js', 'phone-lib.js', 'contacts.js', 'network.js', 'discover.js', 'webpush.js', 'orb.js', 'thread.js', 'constellation.js', 'orb3d.js', 'tap.js', 'idv.js', 'university.js', 'qr-gen.js', 'qr-scan.js', 'trust.js', 'staff.js', 'update.js', 'feedback.js', 'gestures.js', 'styles.css', 'manifest.webmanifest', 'logo.svg', 'favicon.svg', 'icon-192.png',
  'privacy.html', 'terms.html', 'data-deletion.html', 'legal.css',
  'fonts/figtree-latin-400-normal.woff2', 'fonts/figtree-latin-500-normal.woff2', 'fonts/figtree-latin-600-normal.woff2'];

export function offlineShell(dir) {
  const hash = createHash('sha256');
  for (const f of SHELL) hash.update(f).update(readFileSync(join(dir, f)));
  const file = join(dir, 'sw.js'), before = readFileSync(file, 'utf8');
  const after = before.replace(/^var VERSION = .*;$/m, `var VERSION = '${hash.digest('hex').slice(0, 16)}';`).replace(/^var FILES = .*;$/m, `var FILES = ${JSON.stringify(SHELL)};`);
  if (after === before || !after.includes('"index.html"')) throw new Error('sw.js: the VERSION and FILES lines were not found');
  writeFileSync(file, after);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) offlineShell(process.argv[2]);
