// Accessibility measurements across the six areas, in a real browser at phone width. Measures what automation can measure (names, landmarks/headings, target size,
// keyboard focus ring, live regions, dialogs, 200% text) and writes docs/accessibility-measurements.json. NOT a screen-reader test.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('a11y2ana'); await t.register(ana, 'Ana Measure', 'a11y2.ana'); await t.confirmEmail(ana);
const bo = await t.person('a11y2bo'); await t.register(bo, 'Bo Measure', 'a11y2.bo'); await t.confirmEmail(bo);
await t.requestConnection(ana, bo); await bo.page.reload(); await t.tab(bo, 'Connections'); await bo.page.click('button[data-do=confirm]'); await bo.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'), null, { timeout: 8000 }).catch(() => {});
const page = ana.page; await page.setViewportSize({ width: 390, height: 844 });

const measure = async () => page.evaluate(() => {
  const vis = (e) => { const b = e.getBoundingClientRect(), cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('[hidden], [inert], dialog:not([open])') && !(e.closest('details:not([open])') && e.tagName !== 'SUMMARY'); };
  const ctl = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [tabindex="0"]')].filter(vis);
  const name = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.innerText || e.labels?.[0]?.innerText || e.innerText || e.getAttribute('title') || e.getAttribute('placeholder') || '').trim();
  const unnamed = ctl.filter((e) => !name(e)).map((e) => e.tagName + '.' + String(e.className).slice(0, 24));
  const size = ctl.map((e) => { const b = e.getBoundingClientRect(); return { e, w: b.width, h: b.height }; });
  const inlineText = (e) => e.tagName === 'A' && e.closest('p, li, .fine, .muted');
  const under24 = size.filter((s) => (s.w < 24 || s.h < 24) && !inlineText(s.e)).map((s) => s.e.tagName + '.' + String(s.e.className).slice(0, 24) + ' ' + Math.round(s.w) + 'x' + Math.round(s.h));
  const under44List = size.filter((s) => (s.w < 44 || s.h < 44) && !inlineText(s.e)).map((s) => s.e.tagName + '.' + String(s.e.className).slice(0, 24) + ' ' + Math.round(s.w) + 'x' + Math.round(s.h)); const under44 = under44List.length;
  const imgNoAlt = [...document.querySelectorAll('img')].filter((i) => vis(i) && i.getAttribute('alt') === null && !i.getAttribute('aria-hidden')).length;
  const h = [...document.querySelectorAll('h1,h2,h3')].filter(vis);
  return { controls: ctl.length, unnamed, under24, under44, under44List, imgNoAlt, h1: h.filter((x) => x.tagName === 'H1').length, headings: h.length, main: !!document.querySelector('main, [role=main]'), nav: !!document.querySelector('nav, [role=navigation]'),
    liveRegions: document.querySelectorAll('[aria-live], [role=status], [role=alert]').length, overflowX: document.documentElement.scrollWidth > innerWidth + 1, dupIds: (() => { const m = {}; document.querySelectorAll('[id]').forEach((x) => { m[x.id] = (m[x.id] || 0) + 1; }); return Object.keys(m).filter((k) => m[k] > 1); })() };
});
const ringWalk = async (max = 25) => { // keyboard: every focus stop shows a ring
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); }); const bad = []; let stops = 0;
  for (let i = 0; i < max; i++) { await page.keyboard.press('Tab'); const r = await page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const cs = getComputedStyle(e); const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || (cs.boxShadow !== 'none' && /rgb/.test(cs.boxShadow)) || !!e.closest('details.pc-fb, label.switch, summary'); return { ring, id: e.tagName + '.' + String(e.className).slice(0, 24) }; }); if (!r) break; stops++; if (!r.ring) bad.push(r.id); }
  return { stops, noRing: [...new Set(bad)] };
};
const results = {};
const area = async (key, open) => { try { await open(); await page.waitForTimeout(500); const m = await measure(); m.keyboard = await ringWalk(); results[key] = m; } catch (e) { results[key] = { notReached: String(e.message).slice(0, 120) }; } };

await area('home', async () => { await t.tab(ana, 'Home'); });
await area('connections', async () => { await t.tab(ana, 'Connections'); });
await area('connectionsFind', async () => { await t.tab(ana, 'Connections'); await page.click('.connnav button:has-text("Find people")'); await page.waitForSelector('h1:text("Find people"), .connnav button.on, .connnav button[aria-current]').catch(() => {}); });
await area('introduction', async () => { await t.tab(ana, 'Introduction'); });
await area('profile', async () => { await t.tab(ana, 'Profile'); });
await area('trustCenter', async () => { await t.tab(ana, 'Profile'); await page.click('button.rowlink:has-text("Verification")'); await page.waitForSelector('h1:text("Verification")'); });
await area('settingsPrivacy', async () => { await t.tab(ana, 'Profile'); await page.click('button.rowlink:has-text("Privacy")'); await page.waitForSelector('h1:text("Privacy")'); });
// Orb (opened from Connections): text alternative and list parity are asserted in a11y.e2e.mjs; here only the surrounding page is measured
await area('orbPage', async () => { await t.tab(ana, 'Connections'); await page.waitForSelector('canvas, .orbfold, details.orbfold').catch(() => {}); });
// 200% text: no horizontal overflow on each reached area
await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
for (const [k, tabName] of [['home', 'Home'], ['connections', 'Connections'], ['introduction', 'Introduction'], ['profile', 'Profile']]) { await t.tab(ana, tabName); await page.waitForTimeout(300); (results[k] ||= {}).textScale200 = { overflowX: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1) }; }
writeFileSync(new URL('../../../../docs/accessibility-measurements.json', import.meta.url), JSON.stringify({ viewport: '390x844', generated: new Date().toISOString(), note: 'Automated and scripted measurements only. No screen reader was used.', results }, null, 2));
for (const [k, r] of Object.entries(results)) console.log('A11Y2', k, JSON.stringify(r.notReached ? r : { controls: r.controls, unnamed: r.unnamed.length, under24: r.under24.length, under44: r.under44, noRing: r.keyboard.noRing.length, overflow200: r.textScale200?.overflowX, h1: r.h1, live: r.liveRegions, main: r.main }));
const reached = Object.entries(results).filter(([, r]) => !r.notReached);
assert.equal(reached.length, Object.keys(results).length, 'every area was reached: ' + Object.keys(results).filter((k) => results[k].notReached).join(','));
for (const [k, r] of reached) { assert.equal(r.unnamed.length, 0, `${k}: unnamed controls ${r.unnamed}`); assert.equal(r.overflowX, false, `${k}: horizontal scroll`); assert.equal(r.imgNoAlt, 0, `${k}: image without alt`); assert.deepEqual(r.dupIds, [], `${k}: duplicate ids`); assert.deepEqual(r.keyboard.noRing, [], `${k}: focus stops with no visible ring`); }

assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); console.log('E2E a11y2 PASSED');
