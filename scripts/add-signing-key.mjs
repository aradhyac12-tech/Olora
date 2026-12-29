// Adds the fingerprint of a new app signing key in the two places that must agree: android-signing.json (server, website) and web/staff.js (upload form).
// Usage: node scripts/add-signing-key.mjs <64 hex digits, with or without colons>. The fingerprint is public; APKForge prints it in every build log as "Certificate SHA-256".
import { readFileSync, writeFileSync } from 'node:fs';
const hex = (process.argv[2] ?? '').replace(/[:\s]/g, '').toUpperCase(); if (!/^[0-9A-F]{64}$/.test(hex)) { console.error('Give the 64 hex digits of the certificate.'); process.exit(1); }
const file = new URL('../android-signing.json', import.meta.url), form = new URL('../web/staff.js', import.meta.url), text = readFileSync(file, 'utf8'), j = JSON.parse(text), own = j.sha256.map((x) => x.replace(/:/g, ''));
if (own.includes(hex)) { console.log('Already there.'); process.exit(0); }
const next = [...own, hex], js = readFileSync(form, 'utf8'), out = js.replace(/OWN_KEYS = \[[^\]]*\]/, `OWN_KEYS = [${next.map((x) => `'${x}'`).join(', ')}]`); if (out === js) throw new Error('OWN_KEYS not found in web/staff.js');
writeFileSync(file, text.replace(/"sha256": \[[^\]]*\]/, `"sha256": [${next.map((x) => `"${x.match(/../g).join(':')}"`).join(', ')}]`)); writeFileSync(form, out); console.log(`${next.length} keys.`);
