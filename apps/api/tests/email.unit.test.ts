// Email: the Resend client (fake fetch only; no email is ever sent), templates, escaping and configuration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MailError, resendMailer, validRecipient } from '../src/trust/mailer.ts';
import { loadTrustConfig } from '../src/trust/config.ts';
import * as T from '../src/email/templates.ts';

const reply = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const mail = (f: typeof fetch) => resendMailer({ apiKey: 'test_key_not_real_123', from: 'Olora <hello@heyolora.com>', fetchImpl: f });
const msg = { to: 'ana@example.com', subject: 'Hello', text: 'Plain', html: '<p>Plain</p>', idempotencyKey: 'k1' };

test('resend: success returns the provider id and sends the right request', async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const m = mail((async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ id: 'em_123' }), { status: 200 }); }) as never);
  assert.deepEqual(await m.send(msg), { id: 'em_123' });
  const h = seen!.init.headers as Record<string, string>, b = JSON.parse(String(seen!.init.body));
  assert.equal(seen!.url, 'https://api.resend.com/emails'); assert.equal(h.Authorization, 'Bearer test_key_not_real_123'); assert.equal(h['Idempotency-Key'], 'k1');
  assert.deepEqual([b.from, b.to, b.subject, b.text, b.html], ['Olora <hello@heyolora.com>', ['ana@example.com'], 'Hello', 'Plain', '<p>Plain</p>']);
});
test('resend: failures are classified; messages never carry the address or the response body', async () => {
  for (const [status, permanent] of [[400, true], [401, true], [403, true], [422, true], [429, false], [500, false], [503, false]] as const) {
    await assert.rejects(mail(reply(status, { message: 'ana@example.com is bad' }) as never).send(msg), (e: unknown) => e instanceof MailError && e.permanent === permanent && e.status === status && !e.message.includes('ana@') && !e.message.includes('bad'), String(status));
  }
  await assert.rejects(mail((async () => { throw new TypeError('socket ana@example.com'); }) as never).send(msg), (e: unknown) => e instanceof MailError && !e.permanent && !e.message.includes('ana@'), 'network errors are transient');
});
test('resend: invalid recipients and header injection are refused before any request', async () => {
  let calls = 0; const m = mail((async () => { calls++; return new Response('{}'); }) as never);
  for (const to of ['', 'nobody', 'a@b', 'a@b.com\r\nBcc: x@y.com', 'a@b.com,c@d.com', '"a"@b.com', 'a b@c.com', 'a@b.com>']) await assert.rejects(m.send({ ...msg, to }), (e: unknown) => e instanceof MailError && e.permanent, JSON.stringify(to));
  await assert.rejects(m.send({ ...msg, subject: 'Hi\r\nBcc: x@y.com' }), MailError); await assert.rejects(m.send({ ...msg, subject: 'x'.repeat(300) }), MailError);
  assert.equal(calls, 0); assert.equal(validRecipient('ana.b+tag@example.co.uk'), true);
});
test('config: Resend needs a key, a sender and an https base address; EMAIL_FROM and MAIL_FROM both work', () => {
  const ok = { MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_0123456789abcdef', EMAIL_FROM: 'Olora <hello@heyolora.com>', APP_BASE_URL: 'https://heyolora.com/' };
  const c = loadTrustConfig(ok); assert.equal(c.mailer.name, 'resend'); assert.equal(c.appBaseUrl, 'https://heyolora.com');
  assert.equal(loadTrustConfig({ ...ok, EMAIL_FROM: undefined, MAIL_FROM: 'hello@heyolora.com' }).mailer.name, 'resend');
  assert.equal(loadTrustConfig({ RESEND_API_KEY: ok.RESEND_API_KEY, EMAIL_FROM: ok.EMAIL_FROM, APP_BASE_URL: ok.APP_BASE_URL }).mailer.name, 'resend', 'a key alone selects Resend');
  for (const bad of [{ RESEND_API_KEY: undefined }, { RESEND_API_KEY: 'short' }, { EMAIL_FROM: 'nonsense' }, { EMAIL_FROM: 'Olora <a@b.com>\r\nBcc: x@y.com' }, { APP_BASE_URL: 'http://heyolora.com' }, { APP_BASE_URL: 'https://heyolora.com/app' }])
    assert.throws(() => loadTrustConfig({ ...ok, ...bad } as never), JSON.stringify(bad));
  assert.equal(loadTrustConfig({ ...ok, APP_BASE_URL: undefined }).appBaseUrl, 'https://heyolora.com', 'unset falls back to the production address, so existing deployments keep starting');
  assert.equal(loadTrustConfig({}).mailer.configured, false);
});
test('templates: every kind renders HTML and plain text, on-brand, with an https button on our own origin', () => {
  const base = 'https://heyolora.com';
  for (const r of [T.welcome(base, 'Ana'), T.introductionRequested(base, 'Ana'), T.introductionConsentNeeded(base, null), T.introductionAccepted(base, 'Ana'), T.connectionConfirmed(base, 'Ana'), T.securityNotice(base, 'Your Olora password was changed', ['It changed.'])]) {
    assert.ok(r.subject.length > 5 && !/[\r\n]/.test(r.subject)); assert.ok(r.html.startsWith('<!doctype html>') && r.html.includes('lang="en"') && r.html.includes('viewport') && r.html.includes('max-width:480px'));
    assert.ok(r.html.includes('background:#1F2328') || r.subject.includes('password'), 'the ink button used everywhere else in Olora'); assert.ok(r.text.includes('Olora') && !r.text.includes('<'));
    assert.ok(!/#e91e63|#ff69b4|#ffc0cb|♥|❤|gradient/i.test(r.html), 'no pink, hearts or gradients');
    for (const href of [...r.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!)) assert.ok(href.startsWith('https://heyolora.com'), href);
  }
});
test('templates: user-provided text is escaped, links cannot leave our origin, text never carries markup', () => {
  const evil = '<script>alert(1)</script>"><img src=x onerror=alert(1)>', w = T.welcome('https://heyolora.com', evil);
  assert.ok(!w.html.includes('<script>') && !w.html.includes('<img src=x') && (w.html.match(/<img/g) ?? []).length === 1 && w.html.includes('&lt;script&gt;'));
  assert.equal(T.esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
  const r = T.render({ subject: 'S\r\nBcc: x@y.com', preheader: 'p', heading: 'h', paragraphs: ['a'], cta: { label: 'Go', url: 'https://evil.example/phish' } }, 'https://heyolora.com');
  assert.ok(!r.subject.includes('\n') && !r.html.includes('evil.example') && r.html.includes('href="https://heyolora.com"'));
  assert.ok(!T.render({ subject: 's', preheader: 'p', heading: 'h', paragraphs: ['a'], cta: { label: 'Go', url: 'javascript:alert(1)' } }, 'https://heyolora.com').html.includes('javascript:'));
});
test('templates: introduction emails reveal no names or private details', () => {
  for (const r of [T.introductionRequested('https://heyolora.com', 'Ana'), T.introductionConsentNeeded('https://heyolora.com', 'Ana'), T.introductionAccepted('https://heyolora.com', 'Ana')]) assert.ok(!/message|target|requester|@/i.test(r.text.replace('heyolora.com', '')), r.subject);
});

test('code emails: the code is in the subject, the text and large in the body; Copy code opens our page with the code after the #', () => {
  for (const k of ['signup', 'reset', 'contact_email', 'password_add'] as const) {
    const r = T.codeEmail('https://heyolora.com', k, '012345', 10); assert.ok(r.subject.startsWith('012345 ') && r.subject.length < 60); assert.match(r.text, /Code: 012345/); assert.match(r.text, /10 minutes/);
    assert.ok(r.html.includes('>012345</span>') && r.html.includes('href="https://heyolora.com/code.html#012345"') && r.html.includes('>Copy code</a>') && r.html.includes('https://heyolora.com/mail-thread.gif') && !/<script/i.test(r.html));
    assert.ok(Buffer.byteLength(r.html) < 20_000, 'Gmail cuts long messages');
  }
  assert.ok(!T.render({ subject: 's', preheader: 'p', heading: 'h', paragraphs: ['a'], code: '"><b>' }, 'https://heyolora.com').html.includes('"><b>'));
});
