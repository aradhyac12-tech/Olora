// The phone library is loaded on demand: once, shared by concurrent callers, recoverable after a failed load, and nothing parses before it is there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const lib = readFileSync(new URL('../../../node_modules/libphonenumber-js/bundle/libphonenumber-max.js', import.meta.url), 'utf8');
function page(plan: Array<'ok' | 'fail'>) {
  const added: string[] = []; let n = 0;
  const sandbox: any = { crypto: globalThis.crypto, TextEncoder, setTimeout, Promise, Object, String, Array };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.document = { createElement: () => ({ remove() {} }), head: { appendChild(el: any) {
    added.push(el.src); const step = plan[n++] ?? 'ok';
    setTimeout(() => { if (step === 'ok') { vm.runInContext(lib, sandbox); el.onload(); } else el.onerror(); }, 5);
  } } };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../../../web/contacts.js', import.meta.url), 'utf8'), sandbox);
  return { S: sandbox.OloraScan, added, sandbox };
}

test('nothing is loaded at start; national numbers are not guessed without the library', () => {
  const { S, added, sandbox } = page(['ok']);
  assert.equal(added.length, 0); assert.equal(sandbox.libphonenumber, undefined);
  assert.equal(S.normPhone('+996555123456'), null, 'without the library nothing is parsed or guessed');
  assert.equal(S.REGIONS.KG.cc, '', 'calling codes wait for the library');
});

test('concurrent callers share one load; afterwards parsing and calling codes work, and later calls load nothing', async () => {
  const { S, added } = page(['ok']);
  const [a, b, c] = await Promise.all([S.ready(), S.ready(), S.ready()]);
  assert.equal(added.length, 1, 'one script element for three callers'); assert.ok(a === b && b === c);
  assert.equal(S.normPhone('+996555123456'), '+996555123456'); assert.equal(S.REGIONS.KG.cc, '996');
  await S.ready(); assert.equal(added.length, 1, 'already there: no second load');
});

test('a failed load rejects, can be asked for again, and the retry succeeds', async () => {
  const { S, added } = page(['fail', 'ok']);
  await assert.rejects(S.ready(), /failed to load/);
  assert.equal(S.normPhone('+996555123456'), null);
  await S.ready(); assert.equal(added.length, 2); assert.equal(S.normPhone('+996555123456'), '+996555123456');
});
