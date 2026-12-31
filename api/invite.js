// The page behind an invitation link: https://heyolora.com/@name/ref#token
// It is the inviter's own page, and its head carries what a chat app shows as the link's preview (name, photo, headline, Olora).
// It is drawn on the server because chat apps do not run scripts. It receives only the public reference: the token stays after the # in the visitor's browser.
const API = (process.env.API_BASE_URL || 'https://olora-api.onrender.com').trim().replace(/\/+$/, '');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const REF = /^[A-Za-z0-9_-]{22}$/;

export function photoUrl(v, api = API) {
  if (typeof v !== 'string' || v.length > 500) return '';
  if (/^\/v1\/avatars\/[A-Za-z0-9_-]{43}$/.test(v)) return api + v;
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') ? u.href : ''; } catch { return ''; }
}
/** card: the inviter; null: this invitation is over or never existed; undefined: the server did not answer in time. */
export function page(card, origin, path, api = API) {
  const name = card ? card.displayName : '', photo = card ? photoUrl(card.avatarUrl, api) : '';
  const title = card ? `${name} invited you to Olora` : card === null ? 'This invitation is no longer open' : 'You are invited to Olora';
  const short = 'Get introduced by someone you both know.', about = 'Olora introduces you to people through someone you both know. Nobody is introduced until everyone agrees.';
  const desc = card && card.headline ? `${card.headline} · ${short}` : short, image = photo || `${origin}/link-card.jpg`;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#06050e">
<meta property="og:type" content="profile"><meta property="og:site_name" content="Olora"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(origin + path)}"><meta property="og:image" content="${esc(image)}"><meta property="og:image:alt" content="${esc(photo ? name : 'Olora')}">${photo ? '' : '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'}
<meta name="twitter:card" content="${photo ? 'summary' : 'summary_large_image'}"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/invite.css"><script src="/invite.js" defer></script></head>
<body><main>
<a class="brand" href="/"><img src="/logo.svg" alt="" width="28" height="28">olora</a>
<section class="card">${card ? `
${photo ? `<img class="face" src="${esc(photo)}" alt="" width="112" height="112" referrerpolicy="no-referrer">` : `<span class="face" aria-hidden="true">${esc(initials)}</span>`}
<h1>${esc(name)}</h1>${card.username ? `<p class="handle">@${esc(card.username)}</p>` : ''}${card.headline ? `<p class="line">${esc(card.headline)}</p>` : ''}
<p class="invited">invited you to Olora</p>` : `<h1>${esc(title)}</h1>${card === null ? '<p class="line">It may have expired or already been used. Ask the person who sent it for a new one.</p>' : ''}`}
</section>
<p class="about">${esc(about)}</p>
${card === null ? '<a class="go" href="/">See what Olora is</a>' : '<a class="go" id="accept" href="/">Accept invitation</a><a class="app" id="app" href="/" hidden>Open in the Olora app</a><p class="small">You decide after signing in. Nothing happens until then.</p><a class="site" href="/">heyolora.com</a>'}
</main></body></html>`;
}

export async function handle(request, api = API) {
  const url = new URL(request.url), fromPath = /^\/(@[^/]+)\/([^/]+)\/?$/.exec(url.pathname), ref = url.searchParams.get('ref') || (fromPath ? fromPath[2] : '');
  let card = null;
  if (REF.test(ref)) {
    try { // a sleeping server must not leave the visitor with an empty screen: after four seconds the page comes without the profile
      const r = await fetch(`${api}/v1/invites/card/${ref}`, { signal: AbortSignal.timeout(4000), headers: { accept: 'application/json' } });
      card = r.ok ? (await r.json()).card : r.status === 404 ? null : undefined;
    } catch { card = undefined; }
  }
  const path = card && card.username ? `/@${encodeURIComponent(card.username)}/${ref}` : fromPath ? url.pathname : '/';
  return new Response(request.method === 'HEAD' ? null : page(card, url.origin, path, api), { status: card === null ? 404 : 200, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex',
    'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  } });
}
export default { fetch: (request) => handle(request) };
