// Pure unit tests (no database): usernames, rate limiter, contracts, Instagram provider, config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/social/rateLimit.ts';
import { ConnectionRequestBody, IntroCreateBody, ProfilePatchBody, SubjectSchema, IdentityBody, BlockBody, UsernameBody, normalizeUsername, usernameProblem, InstagramStartBody } from '../src/contracts/index.ts';
import { metaProvider, unifiedProvider } from '../src/social/instagram.ts';
import { loadConfig } from '../src/server/config.ts';

test('usernames: normalisation, legal shapes and reasons', () => {
  assert.equal(normalizeUsername('  @Ann.Lee_1 '), 'ann.lee_1');
  assert.equal(normalizeUsername('a1b'), 'a1b'); assert.equal(normalizeUsername('x'.repeat(30)), 'x'.repeat(30));
  for (const bad of ['', 'ab', 'x'.repeat(31), '.abc', 'abc.', '_abc', 'abc_', 'a..b', 'a__b', 'a._b', 'a b', 'ünï', 'a-b', 'admin', 'OLORA', '<b>', 'a/b', 'a@b', null, 5, undefined]) assert.equal(normalizeUsername(bad), null, String(bad));
  assert.deepEqual(['ab', 'x'.repeat(31), 'a b', '.abc', 'a..b', 'admin', 'good_name'].map(usernameProblem), ['too_short', 'too_long', 'characters', 'edges', 'repeated', 'reserved', null]);
  assert.equal(UsernameBody.parse({ username: '@Ann' + '.x' }).username, 'ann.x');
  for (const bad of [{ username: 'a b' }, { username: 'ann', extra: 1 }, {}]) assert.equal(UsernameBody.safeParse(bad).success, false);
});

test('rate limiter: window, blocking, reset, independent keys, pruning', () => {
  let t = 1000; const rl = new RateLimiter(() => t);
  for (let i = 0; i < 3; i++) assert.equal(rl.hit('k', 3, 1000).ok, true);
  const over = rl.hit('k', 3, 1000); assert.equal(over.ok, false); assert.ok(over.retryAfterMs > 0 && over.retryAfterMs <= 1000);
  assert.equal(rl.hit('other', 3, 1000).ok, true);
  assert.equal(rl.blocked('k', 3), true); assert.equal(rl.blocked('other', 3), false);
  t += 1001; assert.equal(rl.blocked('k', 3), false); assert.equal(rl.hit('k', 3, 1000).ok, true);
  assert.equal(rl.hit('zero', 0, 1000).ok, false);
});


test('contracts: connection requests need a username and a trusted type', () => {
  assert.ok(ConnectionRequestBody.safeParse({ username: 'ann.lee', relationshipType: 'colleague' }).success);
  assert.ok(ConnectionRequestBody.safeParse({ username: '@Ann', relationshipType: 'family', note: 'we met' }).success);
  for (const bad of [{ username: 'ann.lee' }, { relationshipType: 'family' }, { username: 'ann.lee', relationshipType: 'imported' }, { username: 'ann.lee', relationshipType: 'family', extra: 1 },
    { username: 'ann.lee', relationshipType: 'family', note: 'a\u0000b' }, { username: 'ann.lee', relationshipType: 'family', note: 'x'.repeat(201) }, { username: 'a b', relationshipType: 'family' }]) assert.equal(ConnectionRequestBody.safeParse(bad).success, false, JSON.stringify(bad));
});

test('contracts: subjects never accept a raw user id or a link; introductions need exactly one target selector', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.ok(SubjectSchema.safeParse({ connectionId: id }).success);
  for (const bad of [{ userId: id }, { invitationToken: 'A'.repeat(43) }, { connectionId: 'x' }, {}, { introductionId: id }]) assert.equal(BlockBody.safeParse({ subject: bad }).success, false);
  assert.ok(IntroCreateBody.safeParse({ connectorId: id, targetId: id, message: 'hi' }).success); assert.ok(IntroCreateBody.safeParse({ connectorId: id, targetUsername: 'tom_x', message: 'hi' }).success);
  assert.equal(IntroCreateBody.safeParse({ connectorId: id, message: 'hi' }).success, false); assert.equal(IntroCreateBody.safeParse({ connectorId: id, targetId: id, targetUsername: 'tom_x', message: 'hi' }).success, false);
  assert.equal(IntroCreateBody.safeParse({ connectorId: id, targetToken: 'A'.repeat(43), message: 'hi' }).success, false, 'link selector is gone');
});

test('contracts: profile and identity bodies', () => {
  assert.equal(ProfilePatchBody.safeParse({}).success, false);
  assert.equal(ProfilePatchBody.safeParse({ displayName: '   ' }).success, false);
  assert.equal(ProfilePatchBody.parse({ displayName: '  Ann  ' }).displayName, 'Ann');
  assert.equal(ProfilePatchBody.safeParse({ avatarUrl: 'https://cdn.example.com/a.png' }).success, false); assert.equal(ProfilePatchBody.safeParse({ avatarUrl: null }).success, false); assert.equal(ProfilePatchBody.safeParse({ displayName: 'A', role: 'admin' }).success, false);
  assert.equal(IdentityBody.parse({ platform: 'github', username: '@ann_lee' }).username, 'ann_lee');
  for (const bad of ['<img src=x>', 'a b', 'a;b', '']) assert.equal(IdentityBody.safeParse({ platform: 'github', username: bad }).success, false, bad);
  assert.equal(IdentityBody.safeParse({ platform: 'instagram', username: 'ann_lee' }).success, false, 'Instagram can only be added through verification');
  assert.equal(InstagramStartBody.parse({}).client, 'web'); assert.equal(InstagramStartBody.safeParse({ client: 'x' }).success, false);
  assert.equal(IdentityBody.safeParse({ platform: 'myspace', username: 'x' }).success, false);
});

test('instagram provider (fake HTTP): authorize URL, code exchange, strict response validation, no token leakage', async () => {
  const cfg = { appId: '1234567890', appSecret: 'secret-secret-secret', redirectUri: 'https://api.example/v1/identities/instagram/callback', webReturnUrl: null, appScheme: 'olora' };
  const p = metaProvider(cfg, (async () => { throw new Error('unused'); }) as unknown as typeof fetch);
  const u = new URL(p.authorizeUrl('STATE')); assert.equal(u.origin + u.pathname, 'https://www.instagram.com/oauth/authorize');
  assert.deepEqual([u.searchParams.get('client_id'), u.searchParams.get('redirect_uri'), u.searchParams.get('response_type'), u.searchParams.get('scope'), u.searchParams.get('state')], ['1234567890', cfg.redirectUri, 'code', 'instagram_business_basic', 'STATE']);
  assert.ok(!u.toString().includes('secret'), 'app secret never in the browser URL');
  const calls: Array<{ url: string; body?: string }> = [];
  const mk = (profile: unknown, tokenShape: 'flat' | 'data' = 'flat', tokenOk = true) => metaProvider(cfg, (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? String(init.body) : undefined });
    if (String(url).startsWith('https://api.instagram.com/oauth/access_token')) return new Response(JSON.stringify(tokenShape === 'flat' ? { access_token: 'TOK', user_id: 1 } : { data: [{ access_token: 'TOK', user_id: 1 }] }), { status: tokenOk ? 200 : 400 });
    return new Response(JSON.stringify(profile), { status: 200 });
  }) as unknown as typeof fetch);
  assert.deepEqual(await mk({ user_id: '17841400', username: 'Ann_IG' }).fetchAccount('code1'), { id: '17841400', username: 'ann_ig' });
  assert.deepEqual(await mk({ id: '99', username: 'x.y' }, 'data').fetchAccount('code2'), { id: '99', username: 'x.y' });
  assert.ok(calls[0]!.body!.includes('client_secret=secret-secret-secret') && calls[0]!.body!.includes('code=code1'), 'secret goes server-to-server in the POST body');
  assert.ok(calls[1]!.url.startsWith('https://graph.instagram.com/') && calls[1]!.url.includes('fields=user_id%2Cusername'));
  for (const bad of [{}, { user_id: 'abc', username: 'x' }, { user_id: '1', username: '<script>' }, { user_id: '1' }, { user_id: '1', username: 'a'.repeat(31) }]) await assert.rejects(mk(bad).fetchAccount('c'), /instagram_bad_profile/);
  await assert.rejects(mk({}, 'flat', false).fetchAccount('c'), /instagram_token_400/);
});

test('retired Instagram environment variables no longer affect service startup', () => {
  const base = { DATABASE_URL: 'postgres://u:p@h/db' };
  assert.equal(loadConfig(base).instagram, null);
  assert.equal(loadConfig({ ...base, INSTAGRAM_APP_ID: 'legacy', INSTAGRAM_APP_SECRET: 'legacy-secret' }).instagram, null);
});

test('unifiedProvider: Facebook Login for Business URL with config_id, server-side exchange, first shared account', async () => {
  const cfg = { appId: '1789359099029447', appSecret: 'secret-secret-secret', redirectUri: 'https://api.example/v1/identities/instagram/callback', configId: '2391322021623356' };
  const u = new URL(unifiedProvider(cfg, (async () => { throw new Error('unused'); }) as unknown as typeof fetch).authorizeUrl('STATE'));
  assert.equal(u.origin + u.pathname, 'https://www.facebook.com/dialog/oauth');
  assert.equal(u.searchParams.get('config_id'), cfg.configId); assert.equal(u.searchParams.get('client_id'), cfg.appId);
  assert.equal(u.searchParams.get('state'), 'STATE'); assert.equal(u.searchParams.get('response_type'), 'code'); assert.equal(u.searchParams.get('scope'), null);
  const p = unifiedProvider(cfg, (async (url: string | URL) => {
    const s = String(url);
    if (s.includes('/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'T' }), { status: 200 });
    if (s.includes('/me/assigned_instagram_accounts')) return new Response(JSON.stringify({ data: [{ id: '17841400', username: 'Ann_IG' }] }), { status: 200 });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch);
  assert.deepEqual(await p.fetchAccount('code'), { id: '17841400', username: 'ann_ig' });
  const none = unifiedProvider(cfg, (async (url: string | URL) => String(url).includes('/oauth/') ? new Response(JSON.stringify({ access_token: 'T' })) : new Response(JSON.stringify({ data: [] }))) as unknown as typeof fetch);
  await assert.rejects(none.fetchAccount('c'), /instagram_no_account/);
});
