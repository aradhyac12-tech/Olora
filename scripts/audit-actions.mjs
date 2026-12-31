// Static check of the web client: every data-do has a handler, every go target has a view, every form has one. Usage: node scripts/audit-actions.mjs <repo root>
import fs from 'node:fs';
const root = process.argv[2];
const files = fs.readdirSync(root + '/web').filter(f => f.endsWith('.js') && !['sw.js','build.js'].includes(f));
const src = files.map(f => fs.readFileSync(root + '/web/' + f, 'utf8')).join('\n');
const used = new Set([...src.matchAll(/data-do="([A-Za-z0-9_]+)"/g)].map(m => m[1]));
for (const m of src.matchAll(/data-do=\\?'([A-Za-z0-9_]+)\\?'/g)) used.add(m[1]);
const defined = new Set();
for (const m of src.matchAll(/(?:O\.DO|DO)\.([A-Za-z0-9_]+)\s*=/g)) defined.add(m[1]);
for (const m of src.matchAll(/^\s{4}([A-Za-z0-9_]+): function/gm)) defined.add(m[1]);
// object-literal handlers in Object.assign(O.DO,{ ... }) and the DO = { ... } block
for (const m of src.matchAll(/^\s{4}([A-Za-z0-9_]+):\s*function/gm)) defined.add(m[1]);
for (const m of src.matchAll(/^\s{2,6}([A-Za-z0-9_]+):\s*[A-Za-z_][A-Za-z0-9_]*,?\s*(?:\/\/.*)?$/gm)) defined.add(m[1]); // shorthand: refresh: retryOld
const missing = [...used].filter(u => !defined.has(u));
console.log('data-do used:', used.size, 'defined:', defined.size);
console.log('used but no handler found:', missing.join(', ') || '(none)');
const forms = new Set([...src.matchAll(/<form[^>]*id="([A-Za-z0-9_]+)"/g)].map(m => m[1]));
const fdef = new Set([...src.matchAll(/FORMS\.([A-Za-z0-9_]+)\s*=/g)].map(m=>m[1]));
for (const m of src.matchAll(/^\s{2,6}([A-Za-z0-9_]+Form):\s*function/gm)) fdef.add(m[1]);
const fdata = [...src.matchAll(/data-form="([A-Za-z0-9_]+)"/g)].forEach(m=>forms.add(m[1]));
console.log('forms without FORMS handler:', [...forms].filter(f=>!fdef.has(f)).join(', ')||'(none)');
const goTo = new Set([...src.matchAll(/data-to="([A-Za-z0-9_]+)"/g)].map(m=>m[1]));
const viewDef = new Set([...src.matchAll(/views\.([A-Za-z0-9_]+)\s*=/g)].map(m=>m[1]));
console.log('go targets without view:', [...goTo].filter(g=>!viewDef.has(g)).join(', ')||'(none)');
