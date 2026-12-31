import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createDecipheriv, createVerify, createPublicKey, hkdfSync, randomBytes } from 'node:crypto';
import { encrypt, endpointAllowed, vapidHeader, webPushFromEnv } from '../src/push/webpush.ts';

const hk = (ikm: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, n));
function browser() { const ecdh = createECDH('prime256v1'); ecdh.generateKeys(); const auth = randomBytes(16); return { ecdh, auth, sub: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }; }

test('payload decrypts with the browser keys (RFC 8291 round trip)', () => {
  const b = browser(), msg = Buffer.from(JSON.stringify({ title: 'Olora', body: 'Something is waiting for your answer.' }));
  const out = encrypt(b.sub, msg);
  const salt = out.subarray(0, 16), idlen = out[20] ?? 0, asPub = out.subarray(21, 21 + idlen), ct = out.subarray(21 + idlen);
  assert.equal(out.readUInt32BE(16), 4096); assert.equal(idlen, 65);
  const prk = hk(b.ecdh.computeSecret(asPub), b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPub]), 32);
  const d = createDecipheriv('aes-128-gcm', hk(prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2); assert.equal(plain.subarray(0, -1).toString(), msg.toString());
});
test('bad keys and oversize payloads are refused', () => {
  const b = browser();
  assert.throws(() => encrypt({ p256dh: 'AAAA', auth: b.sub.auth }, Buffer.from('x')));
  assert.throws(() => encrypt(b.sub, Buffer.alloc(4000)));
});
test('VAPID header carries a valid ES256 signature for the push service origin', () => {
  const k = createECDH('prime256v1'); k.generateKeys();
  const pub = k.getPublicKey().toString('base64url'), priv = k.getPrivateKey().toString('base64url');
  const h = vapidHeader('https://fcm.googleapis.com/fcm/send/abc', 'mailto:a@b.example', pub, priv, 1_700_000_000_000);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=(.+)$/.exec(h)!; assert.equal(m[4], pub);
  assert.equal(JSON.parse(Buffer.from(m[2] ?? '', 'base64url').toString()).aud, 'https://fcm.googleapis.com');
  const p = k.getPublicKey(); const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(createVerify('SHA256').update(`${m[1]}.${m[2]}`).verify({ key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3] ?? '', 'base64url')));
});
test('endpoints: only https browser push services', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2.notify.windows.com/x']) assert.ok(endpointAllowed(ok), ok);
  for (const no of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://u:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x']) assert.ok(!endpointAllowed(no), no);
});
test('sender: disabled without matching keys; maps status codes', async () => {
  assert.equal(webPushFromEnv({}).configured, false);
  assert.equal(webPushFromEnv({ VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: 'y', VAPID_SUBJECT: 'mailto:a@b.example' }).configured, false);
  const k = createECDH('prime256v1'); k.generateKeys(); const env = { VAPID_PUBLIC_KEY: k.getPublicKey().toString('base64url'), VAPID_PRIVATE_KEY: k.getPrivateKey().toString('base64url'), VAPID_SUBJECT: 'mailto:a@b.example' };
  const b = browser(), sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', ...b.sub };
  const run = async (status: number) => webPushFromEnv(env, (async () => new Response(null, { status })) as typeof fetch).send(sub, 'hi');
  assert.equal(await run(201), 'sent'); assert.equal(await run(410), 'dead'); assert.equal(await run(404), 'dead'); assert.equal(await run(429), 'retry'); assert.equal(await run(500), 'retry');
  assert.equal(await webPushFromEnv(env, (async () => { throw new Error('x'); }) as typeof fetch).send(sub, 'hi'), 'retry');
  assert.equal(await webPushFromEnv(env).send({ ...sub, endpoint: 'https://evil.example/x' }, 'hi'), 'dead');
});
