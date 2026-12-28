// Load-time measurement, old versus new, same machine, same server, same browser build. Not part of the default run: E2E_ONLY="perf".
// OLD = the page as it was before this pass (blocking scripts, phone library fetched up front); NEW = the page as shipped (ordered loader after the stylesheet, phone library on demand).
// The old page is the new index.html rewritten in the browser by a route, so both variants run the very same files.
// Usage: node perf.e2e.mjs <webDir> <baseUrl> <shotsDir>      env: PERF_RUNS (default 7)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import * as t from './support.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const RUNS = Number(process.env.PERF_RUNS || 7);
await t.start();
// a registered, signed-in person whose session is reused by every signed-in run
const me = await t.person('perfme'); await t.register(me, 'Perf Person', 'perf.person'); await t.confirmEmail(me);
const state = await me.ctx.storageState();
const html = await (await me.page.request.get(t.base + '/')).text();
const LIST = ['config.js', 'build.js', 'health.js', 'app.js', 'signin.js', 'phone-lib.js', 'contacts.js', 'network.js', 'discover.js', 'orb.js', 'thread.js', 'constellation.js', 'orb3d.js', 'tap.js', 'idv.js', 'university.js', 'trust.js', 'staff.js', 'webpush.js', 'update.js', 'feedback.js', 'gestures.js'];
const tags = (extra) => LIST.map((f) => `<script src="${f}"${extra}></script>`).join('\n');
const OLD = html.replace('<script src="load.js"></script>', tags('')); // before this pass: blocking scripts, phone library up front
const NEW = html;
const PROFILES = { 'unthrottled': null, 'phone-ish (slow 4G, 4x CPU)': { down: 1.6e6 / 8, up: 750e3 / 8, latency: 150, cpu: 4 } };
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[s.length >> 1] * 10) / 10 : null; };
const exe = process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {};

async function one(browser, variant, signedIn, prof, cache) {
  const ctx = await browser.newContext({ viewport: t.PHONE, ...(signedIn ? { storageState: state } : {}) });
  await ctx.addInitScript(() => { window.__ready = null; new MutationObserver((_, o) => { if (document.querySelector('[data-do]')) { window.__ready = performance.now(); o.disconnect(); } }).observe(document, { childList: true, subtree: true }); });
  const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
  await page.route(t.base + '/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: variant === 'old' ? OLD : NEW }));
  await cdp.send('Performance.enable');
  if (prof) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, downloadThroughput: prof.down, uploadThroughput: prof.up, latency: prof.latency }); await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu }); }
  if (cache === 'warm') { await page.goto(t.base + '/'); await page.waitForFunction(() => window.__ready !== null); await page.waitForTimeout(500); }
  const t0 = Date.now(); await page.goto(t.base + '/', { waitUntil: 'load' }); await page.waitForFunction(() => window.__ready !== null, null, { timeout: 60000 }); await page.waitForTimeout(800);
  const m = await page.evaluate(() => new Promise((res) => {
    let lcp = 0; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch { /* unsupported */ }
    setTimeout(() => {
      const nav = performance.getEntriesByType('navigation')[0], fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const rs = performance.getEntriesByType('resource'), js = rs.filter((r) => /\.js(\?|$)/.test(r.name)), api = rs.filter((r) => r.name.includes('/v1/'));
      res({ fcp: fcp ? fcp.startTime : null, lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, ready: window.__ready, jsKB: js.reduce((s, r) => s + (r.transferSize || 0), 0) / 1024, jsDecodedKB: js.reduce((s, r) => s + (r.decodedBodySize || 0), 0) / 1024, jsFiles: js.length, apiFirst: api[0] ? api[0].duration : null, apiMax: api.length ? Math.max(...api.map((r) => r.duration)) : null, phoneLib: js.some((r) => /phone-lib/.test(r.name)) });
    }, 300);
  }));
  const pm = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  m.scriptMs = pm.ScriptDuration * 1000; m.taskMs = pm.TaskDuration * 1000; m.wallMs = Date.now() - t0;
  await ctx.close(); return m;
}
const results = [];
const browser = await chromium.launch(exe);
for (const [pname, prof] of Object.entries(PROFILES)) for (const signedIn of [false, true]) for (const cache of ['cold', 'warm']) {
  const row = { profile: pname, screen: signedIn ? 'signed-in home' : 'signed-out landing', cache };
  for (const variant of ['old', 'new']) {
    const runs = []; for (let i = 0; i < RUNS; i++) runs.push(await one(browser, variant, signedIn, prof, cache));
    const k = (f) => median(runs.map((r) => r[f]).filter((v) => v !== null && v !== undefined));
    row[variant] = { FCP: k('fcp'), LCP: k('lcp'), DCL: k('dcl'), load: k('load'), appReady: k('ready'), jsTransferKB: k('jsKB'), jsDecodedKB: k('jsDecodedKB'), jsFiles: k('jsFiles'), scriptExecMs: k('scriptMs'), apiFirstMs: k('apiFirst'), apiMaxMs: k('apiMax'), phoneLibFetched: runs.every((r) => r.phoneLib) };
  }
  results.push(row); console.log(JSON.stringify(row));
}
await browser.close();
writeFileSync(`${t.shots}/perf-results.json`, JSON.stringify({ runsPerCell: RUNS, results }, null, 2));
await t.stop(); console.log('E2E perf DONE (' + RUNS + ' runs per cell, medians, ms unless noted)');
