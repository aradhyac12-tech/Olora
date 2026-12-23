// Slice 5.6: a one-time code texted to a member's number proves they control it. Real app, real PostgreSQL, a capturing texter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);

test('phone verification: code sent, wrong guesses count, right code verifies, a new number starts again', { skip }, async () => {
  const w = await world(); const ana = await w.member('Ana');
  await w.refused(400, 'INVALID_INPUT', ana, 'POST', '/v1/contact/phone/code', {}); // no number saved yet
  const saved = await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+91 98765 43210' });
  assert.equal(saved.contact.verified, false); assert.equal(saved.contact.deliveryAvailable, true);
  await w.expect(201, ana, 'POST', '/v1/contact/phone/code', {});
  assert.equal(w.texts.length, 1); assert.equal(w.texts[0]!.to, '+919876543210'); assert.match(w.texts[0]!.code, /^\d{6}$/);
  assert.equal(await num(`SELECT count(*)::int AS n FROM verification_codes WHERE purpose = 'contact_phone' AND code_hash NOT LIKE 'scrypt$%'`), 0, 'only a salted hash is stored');
  await w.refused(429, 'COOLDOWN', ana, 'POST', '/v1/contact/phone/code', {}); // one code a minute
  const wrong = w.texts[0]!.code === '000000' ? '111111' : '000000';
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/contact/phone/verify', { code: wrong });
  const ok = await w.expect(200, ana, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code });
  assert.equal(ok.contact.verified, true);
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code }); // single use
  assert.equal((await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+919876543210' })).contact.verified, true, 'saving the same number keeps it verified');
  assert.equal((await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+996 555 123 456' })).contact.verified, false, 'a different number is not verified');
});

test('phone verification: a code does not verify a number changed after it was sent; five wrong guesses burn it', { skip }, async () => {
  const w = await world(); const bo = await w.member('Bo');
  await w.expect(200, bo, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  await w.expect(201, bo, 'POST', '/v1/contact/phone/code', {});
  const code = w.texts[0]!.code;
  await w.expect(200, bo, 'PUT', '/v1/contact/phone', { phone: '+919876543211' });
  await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code });
  assert.equal((await w.expect(200, bo, 'GET', '/v1/contact/phone')).contact.verified, false);
  await q(`UPDATE verification_codes SET created_at = now() - interval '2 minutes', expires_at = now() + interval '8 minutes' WHERE user_id = $1`, [bo.id]);
  await w.expect(201, bo, 'POST', '/v1/contact/phone/code', {});
  const fresh = w.texts[1]!.code, bad = fresh === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code: bad });
  await w.refused(422, 'CODE_INVALID', bo, 'POST', '/v1/contact/phone/verify', { code: fresh }); // burned: even the right code no longer works
});

test('phone verification: with no provider the API says so and nothing is pretended', { skip }, async () => {
  const w = await world({ text: false }); const cy = await w.member('Cy');
  await w.expect(200, cy, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  assert.equal((await w.expect(200, cy, 'GET', '/v1/contact/phone')).contact.deliveryAvailable, false);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', cy, 'POST', '/v1/contact/phone/code', {});
  assert.equal(w.texts.length, 0);
});

const SECRET = { 'x-telegram-bot-api-secret-token': 'test_secret_0123456789' };
const tokenOf = (url: string) => url.split('start=')[1]!;

test('telegram: the member opens the one-time link, shares their own contact, and the saved number is confirmed', { skip }, async () => {
  const w = await world({ tg: true }); const dee = await w.member('Dee');
  await w.refused(400, 'INVALID_INPUT', dee, 'POST', '/v1/contact/phone/telegram', {}); // nothing saved yet
  await w.expect(200, dee, 'PUT', '/v1/contact/phone', { phone: '+996 555 123 456' });
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.telegramAvailable, true);
  const link = (await w.expect(201, dee, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  assert.match(link, /^https:\/\/t\.me\/olora_test_bot\?start=[A-Za-z0-9_-]{20,}$/);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links WHERE token_hash = '${tokenOf(link)}'`), 0, 'the token itself is not stored');
  await w.refused(401, 'UNAUTHENTICATED', null, 'POST', '/v1/telegram/webhook', { message: {} }); // no secret
  await w.refused(401, 'UNAUTHENTICATED', null, 'POST', '/v1/telegram/webhook', { message: {} }, { 'x-telegram-bot-api-secret-token': 'wrong_secret_0123456789' });
  const chat = { id: 777, type: 'private' }, from = { id: 777 };
  const asked = await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET);
  assert.deepEqual([asked.method, asked.chat_id], ['sendMessage', 777], 'the answer is the body of the same request: no second connection'); assert.ok(JSON.stringify(asked).includes('request_contact')); assert.match(asked.text, /ending in 56/);
  assert.ok(JSON.stringify(await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start' } }, SECRET)).includes('request_contact'), 'pressing Start again carries on');
  // someone else's contact card proves nothing
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '996555123456', user_id: 999 } } }, SECRET);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, false);
  // their own, but a different number than the one saved
  assert.match((await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '996555999999', user_id: 777 } } }, SECRET)).text, /ending in 99.*ends in 56/, 'says which number differs');
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, false);
  // their own and the saved number
  await w.expect(201, dee, 'POST', '/v1/contact/phone/telegram', {}); // asking Olora for a second link does not break the chat that is already open
  assert.match((await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '+996555123456', user_id: 777 } } }, SECRET)).text, /verified/);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, true);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links WHERE expires_at <> 'infinity'`), 0, 'the link is single use');
  // from now on the bot knows them: a bare Start, the old link, or sharing again all say so at once
  const tell = async (more: object) => (await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, ...more } }, SECRET)).text as string;
  for (const more of [{ text: '/start' }, { text: '/start ' + tokenOf(link) }, { contact: { phone_number: '996555123456', user_id: 777 } }]) assert.match(await tell(more), /ending in 56 is already verified/);
  assert.equal((await w.expect(200, dee, 'GET', '/v1/account/export')).telegramAccount.length, 1);
  // a number verified before the bot remembered anyone is recognised once its owner shares it, and remembered after that
  await q(`DELETE FROM telegram_links`); assert.match(await tell({ text: '/start' }), /verifies your mobile number/); assert.match(await tell({ contact: { phone_number: '996555123456', user_id: 777 } }), /already verified/); assert.match(await tell({ text: '/start' }), /already verified/);
  // changing the number forgets the Telegram account
  await w.expect(200, dee, 'PUT', '/v1/contact/phone', { phone: '+996555123457' }); assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links`), 0);
  assert.match(await tell({ contact: { phone_number: '996555123457', user_id: 777 } }), /not verified on Olora yet/, 'sharing without a link never verifies anything');
  assert.equal((await w.expect(200, dee, 'GET', '/v1/contact/phone')).contact.verified, false);
});

test('telegram: an expired or unknown link confirms nothing, and a contact without opening a link is ignored', { skip }, async () => {
  const w = await world({ tg: true }); const eli = await w.member('Eli');
  await w.expect(200, eli, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  const link = (await w.expect(201, eli, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  await q(`UPDATE telegram_links SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [eli.id]);
  const chat = { id: 5, type: 'private' }, from = { id: 5 };
  assert.match((await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET)).text, /run out/);
  assert.match((await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: 'hello' } }, SECRET)).text, /verifies your mobile number/, 'never silent');
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: '919876543210', user_id: 5 } } }, SECRET);
  assert.equal((await w.expect(200, eli, 'GET', '/v1/contact/phone')).contact.verified, false);
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id: 5, type: 'group' }, from, text: '/start x' } }, SECRET); // groups are ignored
});

test('telegram: with no bot configured the link is refused and the webhook does not exist', { skip }, async () => {
  const w = await world(); const fay = await w.member('Fay');
  await w.expect(200, fay, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  assert.equal((await w.expect(200, fay, 'GET', '/v1/contact/phone')).contact.telegramAvailable, false);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', fay, 'POST', '/v1/contact/phone/telegram', {});
  await w.refused(404, 'NOT_FOUND', null, 'POST', '/v1/telegram/webhook', {}, SECRET);
});

test('telegram: a link is claimed by one Telegram account only; replay, concurrent starts and a stolen link do not confirm anything', { skip }, async () => {
  const w = await world({ tg: true }); const gus = await w.member('Gus');
  await w.expect(200, gus, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  const link = (await w.expect(201, gus, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const start = (id: number) => w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id, type: 'private' }, from: { id }, text: '/start ' + tokenOf(link) } }, SECRET);
  await Promise.all([start(11), start(12), start(13), start(14)]); // four accounts race for one link
  const owners = await q(`SELECT telegram_user_id FROM telegram_links WHERE user_id = $1`, [gus.id]);
  assert.equal(owners.length, 1); const winner = Number(owners[0]!.telegram_user_id);
  assert.ok([11, 12, 13, 14].includes(winner), 'exactly one account holds the link');
  const losers = [11, 12, 13, 14].filter((x) => x !== winner);
  await start(losers[0]!); // replay by another account: it does not take the link over
  assert.equal(Number((await q(`SELECT telegram_user_id FROM telegram_links WHERE user_id = $1`, [gus.id]))[0]!.telegram_user_id), winner);
  const share = (id: number) => w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat: { id, type: 'private' }, from: { id }, contact: { phone_number: '919876543210', user_id: id } } }, SECRET);
  await share(losers[0]!); // a loser who owns the same number still confirms nothing for this link
  assert.equal((await w.expect(200, gus, 'GET', '/v1/contact/phone')).contact.verified, false);
  await share(winner);
  assert.equal((await w.expect(200, gus, 'GET', '/v1/contact/phone')).contact.verified, true);
  assert.match((await start(winner)).text, /already verified/); // replay after success
  assert.match((await start(losers[0]!)).text, /already used/);
});

test('telegram: an old expired claim does not block the same Telegram account from a new link', { skip }, async () => {
  const w = await world({ tg: true }); const hal = await w.member('Hal'); const ida = await w.member('Ida');
  for (const m of [hal, ida]) await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone: m === hal ? '+919876543210' : '+919876543211' });
  const a = (await w.expect(201, hal, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const from = { id: 21 }, chat = { id: 21, type: 'private' };
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(a) } }, SECRET);
  await q(`UPDATE telegram_links SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [hal.id]);
  const b = (await w.expect(201, ida, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const again = await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(b) } }, SECRET);
  assert.equal(await num(`SELECT count(*)::int AS n FROM telegram_links WHERE user_id = '${ida.id}' AND telegram_user_id = 21`), 1);
  assert.match(JSON.stringify(again), /Share my number/);
  // the same Telegram account, a newer link while the earlier one is still open: the newest wins at once
  const c = (await w.expect(201, hal, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  assert.match((await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(c) } }, SECRET)).text, /ending in 10/);
});

test('telegram_links: the database refuses a second open link for one Telegram account', { skip }, async () => {
  const w = await world({ tg: true }); const jo = await w.member('Jo'); const kit = await w.member('Kit');
  await q(`INSERT INTO telegram_links (token_hash, user_id, telegram_user_id, expires_at) VALUES ('h1', $1, 31, now() + interval '5 minutes')`, [jo.id]);
  await assert.rejects(q(`INSERT INTO telegram_links (token_hash, user_id, telegram_user_id, expires_at) VALUES ('h2', $1, 31, now() + interval '5 minutes')`, [kit.id]), /telegram_links_one_account/);
});

// ---- Phase 2G validation pass. NOT EXECUTED in the authoring sandbox (no PostgreSQL / no dependencies): run `npm run test:pgstore`.
const events = (userId: string) => num(`SELECT count(*)::int AS n FROM verification_events WHERE user_id = $1 AND dimension = 'contact' AND event LIKE 'phone_verified_%'`, [userId]);

test('telegram: a retried webhook delivery creates exactly one history event; the matching token is rebuilt at once, and only if the member opted in', { skip }, async () => {
  const w = await world({ tg: true }); const eve = await w.member('Eve'), off = await w.member('Off');
  for (const [m, tgId, phone, optIn] of [[eve, 801, '+996555123001', true], [off, 802, '+996555123002', false]] as const) {
    await w.verifyContact(m);
    if (optIn) await w.expect(200, m, 'PUT', '/v1/finding', { byPhone: true });
    await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone });
    const link = (await w.expect(201, m, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
    const chat = { id: tgId, type: 'private' }, from = { id: tgId };
    await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET);
    const share = { message: { chat, from, contact: { phone_number: phone, user_id: tgId } } };
    await w.expect(200, null, 'POST', '/v1/telegram/webhook', share, SECRET);
    await w.expect(200, null, 'POST', '/v1/telegram/webhook', share, SECRET); // the platform re-delivers the same update
    await w.expect(200, null, 'POST', '/v1/telegram/webhook', share, SECRET);
    assert.equal(await events(m.id), 1, 'exactly one event after three deliveries');
  }
  const tok = (id: string) => num(`SELECT count(*)::int AS n FROM contact_match_tokens WHERE user_id = $1 AND channel = 'phone'`, [id]);
  assert.ok(await tok(eve.id) > 0, 'opted in: the token exists right after Telegram verification, no maintenance run needed');
  assert.equal(await tok(off.id), 0, 'not opted in: no token is created');
});

test('sms: one event per verification; repeating the request does not add one; sms and telegram leave the same state', { skip }, async () => {
  const w = await world({ tg: true }); const sam = await w.member('Sam');
  await w.expect(200, sam, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  await w.expect(201, sam, 'POST', '/v1/contact/phone/code', {});
  await w.expect(200, sam, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code });
  await w.refused(422, 'CODE_INVALID', sam, 'POST', '/v1/contact/phone/verify', { code: w.texts[0]!.code }); // replay of a used code
  assert.equal(await events(sam.id), 1);
  const ev = (await q(`SELECT event, from_status, to_status, actor_id FROM verification_events WHERE user_id = $1 AND event LIKE 'phone_verified_%'`, [sam.id]))[0]!;
  assert.deepEqual([ev.event, ev.from_status, ev.to_status, ev.actor_id], ['phone_verified_sms', 'unverified', 'verified', sam.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM verification_events WHERE user_id = $1 AND (reason_code ILIKE '%' || $2 || '%')`, [sam.id, w.texts[0]!.code]), 0, 'no code in the history');
});

test('capabilities: all SMS/Telegram combinations report operational methods and enforce the same availability', { skip }, async () => {
  const cases = [
    { name: 'neither', text: false, tg: false, sms: 'UNAVAILABLE', telegram: 'UNAVAILABLE', overall: false },
    { name: 'SMS only', text: true, tg: false, sms: 'AVAILABLE', telegram: 'UNAVAILABLE', overall: true },
    { name: 'Telegram only', text: false, tg: true, sms: 'UNAVAILABLE', telegram: 'AVAILABLE', overall: true },
    { name: 'both', text: true, tg: true, sms: 'AVAILABLE', telegram: 'AVAILABLE', overall: true },
  ] as const;
  for (const [i, c] of cases.entries()) {
    const w = await world({ text: c.text, tg: c.tg }); const m = await w.member(`Cap${i}`);
    const raw = await w.call(m, 'GET', '/v1/capabilities'); assert.equal(raw.status, 200, raw.text);
    assert.ok(!('telegramSecret' in raw.json.capabilities), `${c.name}: the webhook secret is never exposed`);
    if (c.tg) assert.ok(!raw.text.includes(SECRET['x-telegram-bot-api-secret-token']), `${c.name}: secret value absent from the body`);
    const caps = raw.json.capabilities;
    assert.equal(caps.phoneVerification, c.overall, `${c.name}: overall phone verification`);
    assert.deepEqual(caps.phoneMethods, { sms: c.sms, telegram: c.telegram }, `${c.name}: per-method status`);
    const saved = await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
    assert.equal(saved.contact.deliveryAvailable, c.text, `${c.name}: SMS readiness on own-contact response`);
    assert.equal(saved.contact.telegramAvailable, c.tg, `${c.name}: Telegram readiness on own-contact response`);
    if (c.text) await w.expect(201, m, 'POST', '/v1/contact/phone/code', {});
    else await w.refused(503, 'DELIVERY_UNAVAILABLE', m, 'POST', '/v1/contact/phone/code', {});
    if (c.tg) await w.expect(201, m, 'POST', '/v1/contact/phone/telegram', {});
    else await w.refused(503, 'DELIVERY_UNAVAILABLE', m, 'POST', '/v1/contact/phone/telegram', {});
  }
});

test('phone verification race: SMS and Telegram may confirm concurrently but create one verified transition', { skip }, async () => {
  const w = await world({ tg: true }); const m = await w.member('DualVerify');
  const phone = '+919876543210';
  await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone });
  await w.expect(201, m, 'POST', '/v1/contact/phone/code', {});
  const code = w.texts[0]!.code;
  const link = (await w.expect(201, m, 'POST', '/v1/contact/phone/telegram', {})).telegram.url as string;
  const tgId = 9981, chat = { id: tgId, type: 'private' }, from = { id: tgId };
  await w.expect(200, null, 'POST', '/v1/telegram/webhook', { message: { chat, from, text: '/start ' + tokenOf(link) } }, SECRET);
  const sms = w.call(m, 'POST', '/v1/contact/phone/verify', { code });
  const telegram = w.call(null, 'POST', '/v1/telegram/webhook', { message: { chat, from, contact: { phone_number: phone, user_id: tgId } } }, SECRET);
  const [sr, tr] = await Promise.all([sms, telegram]);
  assert.ok(sr.status === 200 || sr.status === 422, `SMS result: ${sr.status} ${sr.text}`);
  assert.equal(tr.status, 200, tr.text);
  assert.equal((await w.expect(200, m, 'GET', '/v1/contact/phone')).contact.verified, true);
  assert.equal(await events(m.id), 1, 'exactly one verification event despite concurrent providers');
  const ev = (await q(`SELECT event FROM verification_events WHERE user_id = $1 AND event LIKE 'phone_verified_%'`, [m.id]))[0]!;
  assert.ok(['phone_verified_sms', 'phone_verified_telegram'].includes(String(ev.event)));
});

test('phone verification race: replacing a number while an SMS code is being consumed never verifies the replacement', { skip }, async () => {
  const w = await world();
  for (let i = 0; i < 8; i++) {
    const m = await w.member(`PhoneSwap${i}`);
    const oldPhone = `+91987654${String(1000 + i).slice(-4)}`;
    const newPhone = `+91987655${String(1000 + i).slice(-4)}`;
    await w.expect(200, m, 'PUT', '/v1/contact/phone', { phone: oldPhone });
    await w.expect(201, m, 'POST', '/v1/contact/phone/code', {});
    const code = w.texts.at(-1)!.code;
    const [verify] = await Promise.all([
      w.call(m, 'POST', '/v1/contact/phone/verify', { code }),
      w.expect(200, m, 'PUT', '/v1/contact/phone', { phone: newPhone }),
    ]);
    assert.ok(verify.status === 200 || verify.status === 422, `verify result: ${verify.status} ${verify.text}`);
    const current = (await w.expect(200, m, 'GET', '/v1/contact/phone')).contact;
    assert.equal(current.phone, newPhone);
    assert.equal(current.verified, false, `round ${i}: code for ${oldPhone} must not verify ${newPhone}`);
  }
});
