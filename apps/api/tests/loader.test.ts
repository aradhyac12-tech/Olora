// The script loader: every file it lists exists, the dependency order is the one the application needs, the phone library is not part of it,
// the HTML starts it exactly once, and the offline shell and OTA bundle carry it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
const web = (f: string) => new URL(`../../../web/${f}`, import.meta.url);
const loader = readFileSync(web('load.js'), 'utf8');
const ORDER: string[] = JSON.parse(/var ORDER = (\[[^\]]*\])/.exec(loader)![1]!.replace(/'/g, '"'));

test('loader lists real files in dependency order, without the lazily loaded phone library', () => {
  for (const f of ORDER) if (!['config.js', 'build.js'].includes(f)) assert.ok(existsSync(web(f)), f); // these two are written by the build
  assert.equal(new Set(ORDER).size, ORDER.length, 'no file twice');
  const at = (f: string) => ORDER.indexOf(f);
  assert.ok(at('config.js') < at('app.js') && at('build.js') < at('app.js'), 'configuration before the application');
  for (const f of ['signin.js', 'contacts.js', 'network.js', 'discover.js', 'orb.js', 'thread.js', 'constellation.js', 'tap.js', 'idv.js', 'university.js', 'trust.js', 'staff.js', 'webpush.js', 'update.js', 'feedback.js', 'gestures.js']) assert.ok(at('app.js') < at(f), `app.js before ${f}`);
  assert.ok(!ORDER.includes('phone-lib.js'), 'phone-lib.js loads on demand');
});

test('index.html starts the loader once and has no other application script', () => {
  const html = readFileSync(web('index.html'), 'utf8'), tags = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tags, ['boot.js', 'load.js']);
});

test('the application starts after the loader has run every script, and still works without a loader', () => {
  for (const f of ['app.js', 'update.js']) { const s = readFileSync(web(f), 'utf8'); assert.match(s, /window\.__oloraLoader/); assert.match(s, /olora:ready/); assert.match(s, /DOMContentLoaded/); }
  assert.match(loader, /__oloraReady = true/); assert.match(loader, /window\.__oloraLoader = /);
});

test('offline shell and build checks include the loader', () => {
  assert.match(readFileSync(new URL('../../../scripts/offline-shell.mjs', import.meta.url), 'utf8'), /'load\.js'/);
  assert.match(readFileSync(new URL('../../../scripts/build-web.mjs', import.meta.url), 'utf8'), /'load\.js'/);
});

// ---- behaviour under failure, run against load.js in a fake page ----
type Outcome = 'ok' | 'fail' | 'throw' | 'hang';
function page(opts: { preload?: Record<string, Outcome>; exec?: Record<string, Outcome>; manualTimers?: boolean; noPreload?: boolean } = {}) {
  const plan = { preload: { ...(opts.preload ?? {}) } as Record<string, Outcome>, exec: { ...(opts.exec ?? {}) } as Record<string, Outcome> };
  const log: string[] = [], executed: string[] = [], events: Array<{ type: string; at: number }> = [], errorListeners: Array<(e: unknown) => void> = [], timers: Array<() => void> = [];
  const box: any = { children: [] as any[], appendChild(c: any) { c.parentNode = box; box.children.push(c); }, removeChild(c: any) { box.children = box.children.filter((x: any) => x !== c); c.parentNode = null; } };
  const later = (fn: () => void) => setTimeout(fn, 1);
  let reloads = 0;
  const sandbox: any = { Promise, Event: class { type: string; constructor(type: string) { this.type = type; } }, CustomEvent: class { type: string; init: unknown; constructor(type: string, init?: unknown) { this.type = type; this.init = init; } }, console };
  sandbox.window = sandbox; sandbox.setTimeout = opts.manualTimers ? (fn: () => void) => { timers.push(fn); return timers.length; } : setTimeout; sandbox.clearTimeout = clearTimeout;
  sandbox.addEventListener = (t: string, fn: (e: unknown) => void) => { if (t === 'error') errorListeners.push(fn); };
  sandbox.location = { reload() { reloads++; } };
  sandbox.document = {
    createElement: (tag: string) => ({ tag, relList: { supports: () => !opts.noPreload }, remove() {}, setAttribute() {}, appendChild() {} }),
    querySelector: () => ({ sheet: {}, addEventListener() {} }), getElementById: () => box, body: box,
    dispatchEvent: (e: { type: string }) => { events.push({ type: e.type, at: executed.length }); },
    head: { appendChild(el: any) {
      const full: string = el.href ?? el.src, src = full.split('?')[0]!;
      if (el.tag === 'link') { log.push(`preload ${full}`); const o = plan.preload[src] ?? 'ok'; if (o === 'ok') later(() => el.onload()); else if (o === 'fail') later(() => el.onerror()); return; }
      log.push(`exec ${full}`); const o = plan.exec[src] ?? 'ok';
      if (o === 'hang') return;
      later(() => { if (o === 'fail') return el.onerror(); executed.push(src); if (o === 'throw') for (const l of errorListeners) l({ filename: `http://x/${src}`, message: 'boom', error: new Error('boom') }); el.onload(); });
    } },
  };
  vm.createContext(sandbox); const run = () => vm.runInContext(loader, sandbox);
  const settle = async (ms = 80) => { await new Promise((r) => setTimeout(r, ms)); };
  return { sandbox, plan, log, executed, events, box, timers, run, settle, reloads: () => reloads, api: () => sandbox.__oloraLoader };
}
const ready = (p: ReturnType<typeof page>) => p.events.filter((e) => e.type === 'olora:ready');
const shown = (p: ReturnType<typeof page>) => p.box.children.some((c: any) => c.id === 'loadError');

test('loader: success runs every script once, in order, and signals ready once, after the last one', async () => {
  const p = page(); p.run(); await p.settle();
  assert.deepEqual(p.executed, ORDER); assert.equal(ready(p).length, 1); assert.equal(ready(p)[0]!.at, ORDER.length, 'not before the last script has run');
  assert.equal(p.sandbox.__oloraReady, true); assert.ok(Object.values(p.api().status()).every((s) => s === 'ok')); assert.equal(shown(p), false);
});

test('loader: the first dependency failing stops everything; nothing after it runs; no ready; a retry message is shown', async () => {
  const p = page({ preload: { 'config.js': 'fail' } }); p.run(); await p.settle();
  assert.deepEqual(p.executed, [], 'no script ran without its dependency'); assert.equal(ready(p).length, 0); assert.equal(p.sandbox.__oloraReady, false); assert.equal(shown(p), true);
  assert.deepEqual([p.api().failure().script, p.api().failure().kind], ['config.js', 'load']); assert.equal(p.events.some((e) => e.type === 'olora:loaderror'), true);
});

test('loader: a middle dependency failing runs only what came before it, once', async () => {
  const p = page({ exec: { 'network.js': 'fail' } }); p.run(); await p.settle();
  assert.deepEqual(p.executed, ORDER.slice(0, ORDER.indexOf('network.js'))); assert.equal(ready(p).length, 0); assert.equal(p.api().failure().script, 'network.js');
  assert.equal(p.api().status()['discover.js'], 'pending', 'later scripts did not start');
});

test('loader: the final script failing is not a success', async () => {
  const p = page({ preload: { 'gestures.js': 'fail' } }); p.run(); await p.settle();
  assert.deepEqual(p.executed, ORDER.slice(0, -1)); assert.equal(ready(p).length, 0, 'no false ready when only the last file is missing'); assert.equal(p.api().failure().script, 'gestures.js'); assert.equal(shown(p), true);
});

test('loader: a successful retry fetches only what failed, never re-runs what already ran, and signals ready exactly once', async () => {
  const p = page({ preload: { 'trust.js': 'fail' } }); p.run(); await p.settle();
  const before = [...p.executed]; assert.equal(ready(p).length, 0);
  p.plan.preload['trust.js'] = 'ok'; p.log.length = 0; p.api().retry(); await p.settle();
  assert.deepEqual(p.executed, ORDER, 'the rest ran, in order'); assert.equal(new Set(p.executed).size, ORDER.length, 'every script ran exactly once');
  assert.ok(before.every((f) => !p.log.some((l) => l.includes(` ${f}`))), 'nothing that had already run was fetched or run again');
  assert.ok(p.log.includes('preload trust.js?r=1'), 'the failed file is asked for under a fresh address');
  assert.equal(ready(p).length, 1); assert.equal(shown(p), false); assert.equal(p.api().failure(), null);
});

test('loader: repeated or concurrent retries and a second copy of the loader cannot start anything twice', async () => {
  const p = page({ exec: { 'orb.js': 'fail' } }); p.run(); await p.settle();
  p.plan.exec['orb.js'] = 'ok'; const r = p.api().retry; r(); r(); r(); await p.settle(); r(); p.run(); await p.settle();
  assert.deepEqual(p.executed, ORDER); assert.equal(ready(p).length, 1, 'one ready event'); assert.equal(p.log.filter((l) => l.startsWith('exec orb.js')).length, 2, 'the failed file was attempted twice in total (the failure and the one retry)');
});

test('loader: a retry that fails again stays recoverable', async () => {
  const p = page({ preload: { 'discover.js': 'fail' } }); p.run(); await p.settle(); p.api().retry(); await p.settle();
  assert.equal(ready(p).length, 0); assert.equal(shown(p), true); assert.equal(p.box.children.filter((c: any) => c.id === 'loadError').length, 1, 'one message, not a pile of them');
  p.plan.preload['discover.js'] = 'ok'; p.api().retry(); await p.settle(); assert.equal(ready(p).length, 1); assert.deepEqual(p.executed, ORDER);
});

test('loader: a script that loads but throws while running is a failure; its retry reloads the page instead of re-running half-done setup', async () => {
  const p = page({ exec: { 'signin.js': 'throw' } }); p.run(); await p.settle();
  assert.equal(ready(p).length, 0); assert.equal(p.api().failure().kind, 'exec'); assert.equal(p.api().failure().script, 'signin.js'); assert.equal(shown(p), true);
  const ran = [...p.executed]; p.api().retry(); await p.settle();
  assert.equal(p.reloads(), 1); assert.deepEqual(p.executed, ran, 'nothing was run a second time');
});

test('loader: a download that never answers times out into the same recoverable state', async () => {
  const p = page({ manualTimers: true, exec: { 'app.js': 'hang' } }); p.run(); await p.settle();
  assert.equal(p.api().status()['app.js'], 'loading'); assert.equal(ready(p).length, 0);
  p.timers.forEach((t) => t()); await p.settle(); // every pending timer fires: the stylesheet fallback (ignored) and the script time limit
  assert.equal(p.api().failure().script, 'app.js'); assert.equal(ready(p).length, 0); assert.equal(shown(p), true);
});

test('loader: without preload support it still loads in order and fails safely', async () => {
  const p = page({ noPreload: true }); p.run(); await p.settle(); assert.deepEqual(p.executed, ORDER); assert.equal(ready(p).length, 1);
  const q = page({ noPreload: true, exec: { 'build.js': 'fail' } }); q.run(); await q.settle(); assert.deepEqual(q.executed, ['config.js']); assert.equal(ready(q).length, 0);
});

test('service worker registration does not depend on a load event that may already have happened', () => {
  const app = readFileSync(web('app.js'), 'utf8');
  assert.match(app, /document\.readyState === 'complete'\) regSw\(\); else window\.addEventListener\('load', regSw\)/);
});

test('offline: every script the app needs to start is kept on the device', async () => {
  const { SHELL } = (await import(new URL('../../../scripts/offline-shell.mjs', import.meta.url).href)) as { SHELL: string[] }; assert.deepEqual(ORDER.filter((f) => !SHELL.includes(f)), [], 'one missing file would stop the whole app without internet');
});
