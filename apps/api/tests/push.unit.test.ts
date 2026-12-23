import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { fcmFromEnv } from '../src/push/fcm.ts';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const account = JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: key, project_id: 'proj' });

test('fcm: unusable settings turn push off instead of crashing', () => {
  for (const raw of [undefined, '', '   ', 'not json', '{}', JSON.stringify({ client_email: 'x' })]) assert.equal(fcmFromEnv(raw).configured, false);
  assert.equal(fcmFromEnv(Buffer.from(account).toString('base64')).configured, true, 'base64 is accepted too');
});

test('fcm: one signed token request, then messages with only a fixed sentence; dead tokens are named; the access token is reused', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []; let answer: { status: number; body: unknown } = { status: 200, body: {} };
  const fetchFn = (async (url: string, init: RequestInit) => { calls.push({ url, init });
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    return new Response(JSON.stringify(answer.body), { status: answer.status }); }) as unknown as typeof fetch;
  const s = fcmFromEnv(account, fetchFn);
  assert.equal(await s.send({ token: 't'.repeat(30), title: 'Olora', body: 'You have a new update.', kind: 'update' }), 'sent');
  const jwt = new URLSearchParams(String(calls[0]!.init.body)).get('assertion')!.split('.');
  assert.equal(jwt.length, 3); assert.equal(JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString()).scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assert.equal(calls[1]!.url, 'https://fcm.googleapis.com/v1/projects/proj/messages:send');
  assert.equal((calls[1]!.init.headers as Record<string, string>).authorization, 'Bearer tok');
  answer = { status: 404, body: { error: { code: 404, status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } } }; // the shape Google really sends
  assert.equal(await s.send({ token: 'u'.repeat(30), title: 'Olora', body: 'x', kind: 'update' }), 'dead');
  answer = { status: 400, body: { error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at message.android' } } };
  assert.notEqual(await s.send({ token: 'u'.repeat(30), title: 'Olora', body: 'x', kind: 'update' }), 'dead', 'a mistake of ours in the message never deletes someone’s phone');
  answer = { status: 503, body: {} };
  assert.equal(await s.send({ token: 'u'.repeat(30), title: 'Olora', body: 'x', kind: 'update' }), 'retry');
  assert.equal(calls.filter((c) => c.url.includes('oauth2')).length, 1, 'the access token is reused');
});
