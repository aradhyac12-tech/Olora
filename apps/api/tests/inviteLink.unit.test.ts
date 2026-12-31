// The website page behind an invitation link: what a chat app's preview reads, and what a hostile profile cannot do to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { inviteRef, invitePaths, refToId } from '../src/growth/invites.ts';
// @ts-expect-error plain JavaScript: the function that Vercel serves
import { handle, page } from '../../../api/invite.js';

const API = 'https://api.example.test', KEY = 'k'.repeat(43);
test('invite link: the public half is the link id, both ways; the token stays after the #', () => {
  const id = randomUUID(), t = 'T'.repeat(43); assert.equal(refToId(inviteRef(id)), id); assert.equal(refToId('x'), null); assert.equal(refToId('!'.repeat(22)), null);
  const p = invitePaths(t, { id, username: 'ana.lind' }).page!; assert.equal(p, `@ana.lind/${inviteRef(id)}#${t}`); assert.ok(!new URL(p, 'https://heyolora.com/').pathname.includes(t));
  assert.equal(invitePaths(t, { id, username: null }).page, null); assert.equal(invitePaths(t).page, null);
});
test('invite page: the preview carries the name, the photo and the headline', () => {
  const h = page({ displayName: 'Ana Lind', username: 'ana.lind', headline: 'Doctor in Osh', avatarUrl: `/v1/avatars/${KEY}` }, 'https://heyolora.com', '/@ana.lind/x', API);
  for (const s of ['property="og:title" content="Ana Lind invited you to Olora"', `property="og:image" content="${API}/v1/avatars/${KEY}"`, 'property="og:site_name" content="Olora"', 'content="Doctor in Osh ·', 'https://heyolora.com/@ana.lind/x', '<h1>Ana Lind</h1>', 'heyolora.com</a>']) assert.ok(h.includes(s), s);
  assert.ok(page({ displayName: 'Bo', username: null, headline: null, avatarUrl: null }, 'https://heyolora.com', '/', API).includes('content="https://heyolora.com/link-card.jpg"'), 'no photo: the Olora picture');
});
test('invite page: hostile text and addresses stay text', () => {
  const evil = `"><script>alert(1)</script><img src=x onerror=alert(1)>`; const h: string = page({ displayName: evil, username: evil, headline: evil, avatarUrl: 'javascript:alert(1)' }, 'https://heyolora.com', '/', API);
  assert.equal((h.match(/<script/g) ?? []).length, 1, 'only our own script'); assert.ok(!h.includes('<img src=x')); assert.ok(!h.includes('javascript:'));
});
test('invite page: over, sleeping server and nonsense each get an honest page', async () => {
  const real = globalThis.fetch; const ask = (f: () => Promise<Response>, path = `/api/invite?ref=${'a'.repeat(22)}`) => { globalThis.fetch = f as typeof fetch; return handle(new Request('https://heyolora.com' + path), API) as Promise<Response>; };
  try {
    let r = await ask(async () => new Response('{}', { status: 404 })); assert.equal(r.status, 404); assert.ok((await r.text()).includes('no longer open'));
    r = await ask(async () => { throw new Error('timeout'); }); assert.equal(r.status, 200); const t = await r.text(); assert.ok(t.includes('You are invited to Olora') && t.includes('id="accept"'));
    r = await ask(async () => new Response('{}', { status: 503 })); assert.equal(r.status, 200);
    let called = false; r = await ask(async () => { called = true; return new Response('{}'); }, '/api/invite?ref=../../v1/me'); assert.equal(r.status, 404); assert.equal(called, false, 'a malformed reference is never sent on');
    assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/); assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally { globalThis.fetch = real; }
});
test('website link: the preview has a picture small enough for WhatsApp, a full address and a description that is not cut off', () => {
  const h = readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8'), v = (k: string) => new RegExp(`property="${k}" content="([^"]*)"`).exec(h)?.[1] ?? '';
  assert.equal(v('og:image'), 'https://heyolora.com/link-card.jpg'); assert.ok(v('og:title').length <= 40 && v('og:description').length <= 45);
  assert.ok(statSync(new URL('../../../web/link-card.jpg', import.meta.url)).size < 300_000);
});
