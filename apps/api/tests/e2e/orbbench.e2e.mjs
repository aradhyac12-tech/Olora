// MEASUREMENT, not a pass/fail journey: how the orb behaves with 0, 1, 10, 50, 100 and 500 confirmed connections.
// The connections are injected into the page's own state (a benchmark fixture, never product data). Headless Chromium renders in software, so these are RELATIVE numbers for comparing sizes on this machine, not phone frame rates.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const me = await t.person('orbbench'); await t.register(me, 'Bench Mark', 'bench.mark');
const cdp = await me.page.context().newCDPSession(me.page); await cdp.send('Performance.enable');
const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const rows = [];
for (const n of [0, 1, 10, 50, 100, 500]) {
  await me.page.evaluate(() => { window.__OLORA_PROBE = true; });
  await t.tab(me, 'Home');
  await me.page.click('button.tab:has-text("Connections")'); await me.page.waitForSelector('#orbFold'); await me.page.waitForTimeout(1200); // let the real (empty) list arrive first
  const t0 = Date.now();
  await me.page.evaluate((count) => {
    const O = window.Olora, now = Date.now();
    O.state.conns = Array.from({ length: count }, (_, i) => ({ id: 'bench-' + i, status: 'confirmed', confirmedAt: new Date(now - i * 86400000).toISOString(), introductionsActive: i % 3 === 0, other: { id: 'u' + i, displayName: 'Person ' + i, avatarUrl: null, username: 'p' + i } }));
    O.render();
  }, n);
  if (!(await me.page.locator('#orbFold[open]').count())) await me.page.click('#orbFold > summary');
  await me.page.waitForSelector('.orb-canvas'); if (n > 0) await me.page.waitForFunction(() => JSON.parse(document.querySelector('.orb-canvas').getAttribute('data-points') || '[]').length > 0); const first = Date.now() - t0;
  await me.page.waitForTimeout(1500); // let the entrance settle
  for (const probe of [true, false]) { // true = the test instrumentation is on (what the page did before this change); false = normal use
    await me.page.evaluate((on) => { window.__OLORA_PROBE = on; }, probe); await me.page.waitForTimeout(500);
    await me.page.evaluate(() => { window.__frames = 0; window.__mut = 0; const c = document.querySelector('.orb-canvas'); window.__mo = new MutationObserver((l) => { window.__mut += l.length; }); window.__mo.observe(c, { attributes: true }); const f = () => { window.__frames++; window.__raf = requestAnimationFrame(f); }; f(); });
    const a = await metric(); await me.page.waitForTimeout(3000);
    const b = await metric();
    const r = await me.page.evaluate(() => { cancelAnimationFrame(window.__raf); window.__mo.disconnect(); return { frames: window.__frames, attrMutations: window.__mut, listed: document.querySelectorAll('article.person').length }; });
    const drawn = probe ? await me.page.evaluate(() => JSON.parse(document.querySelector('.orb-canvas').getAttribute('data-points') || '[]').length) : rows[rows.length - 1].drawn;
    const secs = 3;
    rows.push({ connections: n, instrumentation: probe, firstPaintMs: first, fps: +(r.frames / secs).toFixed(1), cpuPctOfOneCore: +(((b.TaskDuration - a.TaskDuration) / secs) * 100).toFixed(1), scriptMsPerSec: +(((b.ScriptDuration - a.ScriptDuration) / secs) * 1000).toFixed(1), heapMB: +(b.JSHeapUsedSize / 1048576).toFixed(1), canvasAttrWritesPerSec: +(r.attrMutations / secs).toFixed(1), drawn, textListed: r.listed });
  }
}
console.log('ORBBENCH ' + JSON.stringify(rows));
assert.equal(rows[0].drawn, 0);
assert.ok(rows.filter((x) => !x.instrumentation).every((x) => x.canvasAttrWritesPerSec === 0), 'normal use writes nothing to the canvas element per frame');
assert.ok(rows.find((x) => x.connections === 500).drawn <= 48, 'the picture is limited to 48 people');
assert.ok(rows.find((x) => x.connections === 500).textListed >= 500, 'but every one of the 500 people is still in the text list');
await t.stop(); t.done('E2E orbbench');
