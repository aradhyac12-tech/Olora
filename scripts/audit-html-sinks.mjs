// Lists every place where a value is joined into an HTML string without esc(): the candidates for HTML injection.
// Usage: node scripts/audit-html-sinks.mjs [--json]. A value is treated as safe when it is wrapped in esc()/escAttr()-style helpers, is a literal, a number conversion, or is on the reviewed list in docs/xss-sink-inventory.md.
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('../web/', import.meta.url);
const SAFE_CALL = /^(esc|O\.esc|attr|String\(\s*Number|Number|Math\.|\(\s*Number|n\(|spin|button|submit|O\.avatar|avatar|O\.handleOf|handleOf|O\.typeOpts|typeOpts|pill|panel|hub)\b/;
const out = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js') && x !== 'sw.js')) {
  const lines = readFileSync(new URL(f, dir), 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (!/['"]</.test(line) && !/>['"]/.test(line) && !/='/.test(line)) return; // only lines that build markup
    const re = /(?:'|")\s*\+\s*([^'"]+?)\s*\+\s*(?:'|")/g; let m;
    while ((m = re.exec(line))) {
      const expr = m[1].trim();
      if (!expr || /^[\d.]+$/.test(expr) || SAFE_CALL.test(expr)) continue;
      out.push({ file: 'web/' + f, line: i + 1, expr: expr.slice(0, 90) });
    }
  });
}
if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 1));
else { for (const o of out) console.log(`${o.file}:${o.line}  ${o.expr}`); console.log(`${out.length} candidates`); }
