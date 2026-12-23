// Browser e2e: Verify your identity. The e2e server has NO identity provider, so the honest end state is "details checked, identity NOT verified".
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const p = await t.person('idvana'); await t.register(p, 'Ana Id', 'ana.id');
const go = async () => { await p.page.evaluate(() => window.Olora.DO.idvOpen()); await p.page.waitForSelector('#idGiven'); };
const pick = async (id, d, m, y) => { await p.page.selectOption(`#${id}D`, String(d)); await p.page.selectOption(`#${id}M`, String(m)); await p.page.selectOption(`#${id}Y`, String(y)); };
const step1 = async (dob) => { await p.page.fill('#idGiven', 'Ana'); await p.page.fill('#idFamily', 'Id'); await pick('idDob', ...dob); await p.page.click('#idvForm1 button[type=submit]'); };

// With no provider the form can only check spelling, so Verification never offers it as identity; the server rules behind it are still exercised below.
await t.trust(p); await p.page.waitForSelector('.v-list'); assert.equal(await p.page.locator('#idvCard, button[data-do=idvOpen]').count(), 0, 'a spelling check is not offered as an identity check');
await t.shot(p, 'idv-card');

// ---- under 18: the server decides, no provider is involved
await go(); await t.see(p, 'You must have completed your 18th birthday'); await t.shot(p, 'idv-step1'); assert.deepEqual(await p.page.evaluate(audit, true), [], 'idv step 1');
const y = new Date().getUTCFullYear(); await step1([1, 1, y - 10]);
await p.page.waitForSelector('#idCountry'); await p.page.selectOption('#idCountry', 'IN'); await p.page.fill('#idNumber', 'K1234567'); await pick('idExp', 1, 1, y + 5);
await p.page.check('#idConsent'); await p.page.click('#idvForm3 button[type=submit]');
await t.see(p, 'Age requirement not met'); await t.see(p, 'completed your 18th birthday');
await p.page.click('button[data-do=idvDone]');

// ---- validation messages come from the server and keep the person on the form
await go(); await step1([5, 6, y - 30]); await p.page.waitForSelector('#idCountry');
await p.page.selectOption('#idCountry', 'IN'); await p.page.fill('#idNumber', 'K1234567'); await pick('idExp', 1, 1, y - 1); await p.page.check('#idConsent'); await p.page.click('#idvForm3 button[type=submit]');
await t.see(p, 'This passport has expired.');
await p.page.fill('#idNumber', 'Q12345'); await pick('idExp', 1, 1, y + 5); await p.page.click('#idvForm3 button[type=submit]'); await t.see(p, 'does not look right for this country');
await p.page.uncheck('#idConsent'); await p.page.fill('#idNumber', 'K1234567'); await p.page.click('#idvForm3 button[type=submit]'); await t.see(p, 'agree to the check');
assert.deepEqual(await p.page.evaluate(audit, true), [], 'idv step 3');

// ---- no provider: input validated, identity NOT verified, no badge
await p.page.check('#idConsent'); await p.page.click('#idvForm3 button[type=submit]');
await t.see(p, 'identity not verified'); await t.see(p, 'NOT verified');
const text = await p.page.innerText('body'); assert.ok(/Input validated:\s*yes/.test(text) && /independently verified:\s*no/.test(text) && /18\+ confirmed:\s*no/.test(text), 'three separate results');
assert.ok(!/Identity verified/.test(text), 'never shows verified');
await t.shot(p, 'idv-result'); assert.deepEqual(await p.page.evaluate(audit, true), [], 'idv result');
await p.page.click('button[data-do=idvDone]');
await t.trust(p); assert.equal((await p.page.innerText('.v-row[data-v=identity] .pill')).trim(), 'Not verified');
await t.noSideScroll(p, 'idv'); await t.stop(); t.done('E2E idv');
