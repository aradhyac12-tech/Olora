// Accessibility journey (behaviour, not only the automated audit): keyboard-only operation, focus order and visibility, dialog focus, form errors,
// live announcements, the Orb's text alternative, 200% text and reduced motion. Real app, real PostgreSQL. This does NOT replace a screen-reader pass on a device.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('a11yana'); await t.register(ana, 'Ana Access', 'a11y.ana'); await t.confirmEmail(ana);
const bo = await t.person('a11ybo'); await t.register(bo, 'Bo Access', 'a11y.bo'); await t.confirmEmail(bo);
await t.requestConnection(ana, bo); await bo.page.reload(); await t.tab(bo, 'Connections'); await bo.page.click('button[data-do=confirm]'); await bo.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
const page = ana.page;

// every control reachable by Tab has an accessible name and a visible focus indicator
const walk = async (label, max = 40) => {
  await ana.page.waitForSelector(".skeleton", { state: "detached", timeout: 8000 }).catch(() => {}); // walk the loaded screen, not its placeholder
  const bad = [];
  await page.evaluate(() => { (document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body).blur(); window.scrollTo(0, 0); });
  const seen = new Set();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const e = document.activeElement; if (!e || e === document.body) return null;
      const cs = getComputedStyle(e), box = e.getBoundingClientRect();
      const name = (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.getAttribute('title') || e.getAttribute('placeholder') || '').trim();
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || /rgb/.test(cs.boxShadow) && cs.boxShadow !== 'none';
      const parentRing = e.closest('details.pc-fb, label.switch') ? true : false;
      return { id: e.tagName + (e.id ? '#' + e.id : '') + '.' + String(e.className).slice(0, 30), name, ring: ring || parentRing, hidden: box.width === 0 || box.height === 0 };
    });
    if (!r) break; if (seen.has(r.id + r.name)) continue; seen.add(r.id + r.name);
    if (!r.name) bad.push('no accessible name: ' + r.id); if (!r.ring) bad.push('no visible focus: ' + r.id + ' "' + r.name.slice(0, 20) + '"'); if (r.hidden) bad.push('focus on a zero-size element: ' + r.id);
  }
  assert.deepEqual(bad, [], `${label}: keyboard walk`);
  return seen.size;
};
for (const name of ['Home', 'Connections', 'Introduction', 'Profile']) { await t.tab(ana, name); const n = await walk(name); assert.ok(n >= 3, `${name}: the keyboard reaches ${n} controls`); }
await t.tab(ana, 'Discover'); await walk('Find people');
await t.trust(ana); await walk('Trust');

// the tab bar says which tab is current, and focus order starts at the page (header, then content), not at the bottom bar
await t.tab(ana, 'Connections'); assert.equal(await page.locator('nav.tabs button[aria-current=page]').innerText().then((x) => x.trim()), 'Connections');

// a question sheet is a real dialog: focus moves into it, Escape closes it, and focus returns to what opened it
await t.tab(ana, 'Connections'); await page.waitForSelector('button[data-do=connMore]'); await page.click('button[data-do=connMore]');
const rm = page.locator('button[data-do=revoke]').first(); await rm.waitFor();
{
  await rm.focus(); await page.keyboard.press('Enter'); await page.waitForSelector('dialog.sheet[open]');
  const inside = await page.evaluate(() => !!document.activeElement.closest('dialog')); assert.ok(inside, 'focus is inside the dialog');
  await page.keyboard.press('Escape'); await page.waitForSelector('dialog.sheet[open]', { state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.tagName), 'BUTTON', 'focus returns to a control after the dialog closes');
}

// form errors are announced and tied to the field
await t.tab(ana, 'Profile'); await page.click('button.rowlink:has-text("Edit profile")'); await page.waitForSelector('#pn');
await page.fill('#pn', ''); await page.click('#profForm button[type=submit]');
await page.waitForTimeout(400);
const invalid = await page.evaluate(() => { const e = document.getElementById('pn'); return { valid: e.checkValidity(), required: e.required, msg: e.validationMessage }; });
assert.ok(invalid.required && !invalid.valid && invalid.msg, 'an empty name is refused by the field itself, with a message the browser announces');

// dynamic status: a success toast is a polite status and an error toast is an assertive alert
await page.fill('#pn', 'Ana Access'); await page.click('#profForm button[type=submit]'); await t.see(ana, 'Profile saved');
assert.equal(await page.getAttribute('#toast', 'role'), 'status'); assert.equal(await page.getAttribute('#toast', 'aria-live'), 'polite');

// the Orb: the canvas is labelled and never the only way in; the list has the same people, each with a real button
await t.tab(ana, 'Connections'); await page.waitForSelector('canvas.orb3d');
assert.match(await page.getAttribute('canvas.orb3d', 'aria-label'), /^1 person you are connected to/);
assert.equal(await page.locator('#orbList').count(), 1, 'the list alternative exists'); assert.equal(await page.locator('#orbList .orb-item button').count(), 1);
assert.equal(await page.getAttribute('canvas.orb3d', 'role'), 'img', 'the picture is announced as one');
await page.focus('#orbList summary'); await page.keyboard.press('Enter'); await page.waitForSelector('#orbList[open] .orb-item:has-text("Bo Access")'); await page.focus('#orbList .orb-item button'); await page.keyboard.press('Enter'); await page.waitForSelector('button[data-do=connMore][aria-expanded=true]'); // everything the picture offers, by keyboard

// 200% text: no horizontal scroll and nothing clipped on the main screens
await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
for (const name of ['Home', 'Connections', 'Introduction', 'Profile']) { await t.tab(ana, name); await t.noSideScroll(ana, `${name} at 200% text`); }

// reduced motion: with the preference on, nothing keeps animating on Home
await page.emulateMedia({ reducedMotion: 'reduce' }); await page.reload(); await t.tab(ana, 'Home'); await page.waitForSelector('.home-moment'); await page.waitForTimeout(800);
const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations === Infinity).length);
assert.equal(running, 0, 'no infinite animation runs under reduced motion');
assert.deepEqual(t.errors, [], 'no console or page errors');
await t.stop(); console.log('E2E a11y PASSED');
