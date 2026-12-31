// One normaliser for every name that is compared, matched or searched: Unicode-safe, accent-insensitive, case-insensitive, punctuation-insensitive.
// "Université de Genève", "UNIVERSITE DE GENEVE" and "universite  de geneve" are the same key. Scripts without case (Arabic, Chinese, Cyrillic) keep their letters.
export function norm(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
/** Host of a website with scheme, "www." and path removed, for matching the same institution across datasets. */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const h = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, ''); return /^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(h) ? h : null; } catch { return null; }
}
/** An https address for display. A site that only offers http is stored as https (browsers upgrade it); never any other scheme, never credentials. */
export function httpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`); if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null; u.protocol = 'https:'; const out = `${u.origin}${u.pathname === '/' ? '' : u.pathname}`; return out.length <= 300 ? out : null; } catch { return null; }
}
