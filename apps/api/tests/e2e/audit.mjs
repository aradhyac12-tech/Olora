// Measures what is on screen: text contrast (WCAG AA) and, on touch widths, the height and width of controls. Runs in the page.
export function audit(touch) {
  const rgba = (s) => { const m = /rgba?\(([^)]+)\)/.exec(s); if (!m) return null; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const shown = (e) => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.visibility === 'hidden' || s.display === 'none' || s.clip === 'rect(0px, 0px, 0px, 0px)') return false; } return true; };
  const name = (e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30)}"`;
  const sheet = document.querySelector('dialog[open]');
  const scope = sheet || document.body, bad = [];
  for (const e of scope.querySelectorAll('*')) {
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !shown(e) || e.closest('svg,option,noscript,[aria-hidden=true],:disabled')) continue;
    { const d = e.closest('details:not([open])'); if (d && !e.closest('summary')) continue; } // closed <details>: not on screen (newer Chrome keeps a box via content-visibility)
    const chain = []; for (let x = e; x; x = x.parentElement) chain.unshift(x);
    let back = rgba(getComputedStyle(document.body).backgroundColor), faded = 1;
    for (const x of chain) { const s = getComputedStyle(x); const c = rgba(s.backgroundColor); if (c && c[3] > 0) back = over(c, back); faded *= Number(s.opacity); }
    if (faded < 0.99) continue; // fading in
    const s = getComputedStyle(e), fore = over(rgba(s.color), back), a = lum(fore), b = lum(back);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 600);
    if (ratio < (large ? 3 : 4.5) - 0.005) bad.push(`contrast ${ratio.toFixed(2)} ${name(e)}`);
  }
  if (touch) {
    for (const e of scope.querySelectorAll('button, select, textarea, input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), label.switch, summary')) {
      if (!shown(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) bad.push(`target ${Math.round(r.width)}x${Math.round(r.height)} ${name(e)}`);
    }
  }
  return bad;
}
