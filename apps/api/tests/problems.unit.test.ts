// Problem reports: what is taken out of them, and which reports count as the same problem. All data is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { clean, fingerprint } from '../src/admin/problems.ts';
import { ProblemsBody } from '../src/contracts/trust.ts';

/** web/health.js in a page that has just enough of a browser. */
function page(o: { off?: boolean; stored?: string; full?: boolean } = {}) {
  const store = new Map<string, string>(o.off ? [['olora.problems.off', '1']] : []); if (o.stored !== undefined) store.set('olora.problems', o.stored); const on: Record<string, Array<(e: unknown) => void>> = {}, listen = (t: string, f: (e: unknown) => void) => { (on[t] ??= []).push(f); }, sent: unknown[] = [], timers: Array<() => void> = [];
  const win: any = { addEventListener: listen, APP_CONFIG: { apiBase: 'https://api.test' }, innerWidth: 400, innerHeight: 800 }; let answer = 201;
  const ctx: any = { window: win, document: { addEventListener: listen, visibilityState: 'visible', createElement: () => ({ getContext: () => null }) }, location: { origin: 'https://x.test' }, performance: { now: () => 900 }, navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-S928B) AppleWebKit Chrome/140.0', onLine: true }, setTimeout: (f: () => void) => { timers.push(f); return timers.length; }, clearTimeout() {}, console, Error,
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { if (o.full) throw new Error('full'); store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } }, fetch: async (u: string, i: { body: string }) => { sent.push({ u, body: JSON.parse(i.body) }); return { ok: answer < 300, status: answer }; } };
  vm.runInNewContext(readFileSync(new URL('../../../web/health.js', import.meta.url), 'utf8'), ctx);
  return { H: win.OloraHealth, fire: (t: string, e: unknown) => (on[t] ?? []).forEach((f) => f(e)), sent: sent as Array<{ u: string; body: { reports: any[] } }>, timers, store, say: (n: number) => { answer = n; }, waiting: () => JSON.parse(store.get('olora.problems') ?? '[]') as any[] };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('nothing of a person stays in a report, on the phone and on the server', () => {
  const H = page().H; for (const f of [(s: string) => clean(s, 600), (s: string) => H.clean(s, 600) as string]) {
    const s = f(`Unexpected token 'H', "Hello Ann, meet me at 5" is not valid JSON for ann.member+x@mail.example.test, +996 555 123 456, 11111111-2222-4333-8444-555555555555 token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abcdefgh`);
    for (const bad of ['Hello', 'meet me', 'Ann', 'ann.', 'example.test', '555 123', '11111111', 'eyJ']) assert.ok(!s.includes(bad), `${bad} in ${s}`);
    assert.ok(!f(`Unexpected token A in JSON: "Ann"`).includes('Ann'));
    const at = f('TypeError: Cannot read properties of undefined (reading \'displayName\')\n    at drawCard (https://heyolora.com/app.js?v=2&t=secretvalue:1826:31)'); assert.ok(at.includes("reading 'displayName'") && at.includes('app.js:1826:31') && !at.includes('secret'), at);
  }
});
test('the same mistake is one problem whatever the numbers and the version; another place is another problem', () => {
  const r = { kind: 'error' as const, name: 'TypeError', message: 'x is undefined at 12', stack: 'TypeError\n at draw (https://a.test/app.js:10:2)' }; assert.equal(fingerprint(r), fingerprint({ ...r, message: 'x is undefined at 977', stack: 'TypeError\n at draw (https://b.test/app.js:99:7)' }));
  assert.notEqual(fingerprint(r), fingerprint({ ...r, stack: 'TypeError\n at send (https://a.test/app.js:10:2)' })); assert.notEqual(fingerprint(r), fingerprint({ ...r, kind: 'crash' }));
});
test('cleaning hostile text ends quickly', () => { const t0 = Date.now(); for (const s of ['a@'.repeat(3000), '"'.repeat(6000), '1 '.repeat(3000), '?'.repeat(6000), `"${'a'.repeat(5999)}`, 'at '.repeat(2000)]) { clean(s, 4000); fingerprint({ kind: 'error', name: 'x', message: s.slice(0, 600), stack: s }); } assert.ok(Date.now() - t0 < 1500, String(Date.now() - t0)); });
test('an app that cannot start is reported without the app, and the report is one the server accepts', async () => {
  const p = page(); p.fire('olora:loaderror', { detail: { kind: 'exec', script: 'app.js', message: 'Unexpected token' } }); assert.equal(p.waiting().length, 1); p.H.flush(); await tick();
  assert.equal(p.sent[0]!.u, 'https://api.test/v1/app/problems'); const b = ProblemsBody.parse(p.sent[0]!.body); assert.deepEqual([b.reports[0]!.kind, b.reports[0]!.name, b.reports[0]!.phone!.model, b.reports[0]!.phone!.system], ['load', 'Olora could not start', 'SM-S928B', 'Android 15']); assert.equal(p.waiting().length, 0);
});
test('repeats are counted, refusals of the server are no failure, and a sleeping server loses nothing', async () => {
  const p = page(), boom = () => p.H.thrown(new TypeError('x of undefined')); boom(); boom(); boom(); assert.equal(p.waiting().length, 1); assert.equal(p.waiting()[0].times, 3);
  p.H.thrown({ code: 'NOT_FOUND', status: 404 }); p.H.thrown(Object.assign(new Error('stop'), { name: 'AbortError' })); p.H.server('GET', '/v1/x', 503); p.fire('error', { message: 'ResizeObserver loop limit exceeded' }); assert.equal(p.waiting().length, 1);
  p.H.server('POST', '/v1/introductions/11111111-2222-4333-8444-555555555555/accept?x=1', 500); assert.equal(p.waiting()[1].message, 'POST /v1/introductions/:id/accept');
  p.say(503); p.H.flush(); await tick(); assert.equal(p.waiting().length, 2, 'kept'); p.say(201); p.H.flush(); await tick(); assert.equal(p.waiting().length, 0);
});
test('switched off: nothing is kept or sent. Full or broken storage never fails the app', async () => {
  const p = page({ off: true }); p.H.thrown(new Error('a')); p.H.flush(); await tick(); assert.equal(p.sent.length + p.waiting().length, 0); p.H.turn(true); p.H.thrown(new Error('b')); assert.equal(p.waiting().length, 1); p.H.turn(false); assert.equal(p.waiting().length, 0);
  page({ full: true }).H.thrown(new Error('c')); for (const s of ['no json', '{}', '[null,5]']) page({ stored: s }).H.thrown(new Error('d'));
});
