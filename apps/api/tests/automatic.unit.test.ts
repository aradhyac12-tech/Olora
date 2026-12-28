import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automatic, type DocCase, type DocReport } from '../src/trust/checks/decide.ts';
const good: DocReport = { lines: 'read', source: 'lines', adult: true, stateSame: true, kindSame: true, portrait: 'yes', nameFits: true, legalName: 'exact', usedElsewhere: false, live: 'followed', printed: { dob: true, expiry: true, number: false, name: false }, colourless: false };
const kase: DocCase = { wantsIdentity: true, camera: true, history: false, warned: false }, chip: DocReport = { ...good, chip: 'genuine', chipSame: true, chipFace: 'yes', chipOriginal: 'yes', chipExpired: false };
const why = (r: DocReport, k: DocCase = kase, m: 'on' | 'chip' | 'off' = 'on') => { const v = automatic(r, k, m); return 'by' in v ? v.by : v.why; };

test('a document is confirmed without a person only when nothing is in doubt', () => {
  assert.equal(why(good), 'pictures'); assert.equal(why(chip), 'chip'); assert.equal(why(chip, kase, 'chip'), 'chip'); assert.deepEqual(why(good, kase, 'chip'), ['no_chip']); assert.deepEqual(why(chip, kase, 'off'), []);
  const one: Array<[DocReport, string]> = [[{ adult: false }, 'age_unclear'], [{ adult: null }, 'age_unclear'], [{ live: 'unusual_camera' }, 'camera_program'], [{ live: undefined }, 'camera_program'], [{ usedElsewhere: true }, 'used_elsewhere'], [{ usedElsewhere: undefined }, 'used_elsewhere'], [{ nameFits: false }, 'name_differs'], [{ legalName: 'mismatch' }, 'name_differs'], [{ lines: 'unclear' }, 'lines_unclear'], [{ source: 'none' }, 'lines_unclear'], [{ expired: true }, 'expired'], [{ stateSame: false }, 'other_document'], [{ kindSame: undefined }, 'other_document'], [{ portrait: 'unsure' }, 'face_unclear'], [{ portrait: 'poor' }, 'face_unclear'], [{ colourless: true }, 'looks_copied'], [{ sidesAlike: true }, 'looks_copied'], [{ printed: null }, 'page_unclear'], [{ printed: { dob: false, expiry: true, number: true, name: true } }, 'page_unclear'], [{ printed: { dob: true, expiry: false, number: false, name: false } }, 'page_unclear'], [{ chip: 'hash_mismatch' }, 'chip_differs'], [{ chip: 'certificate_revoked' }, 'chip_differs']];
  for (const [change, code] of one) assert.deepEqual(why({ ...good, ...change }), [code], JSON.stringify(change));
  assert.equal(why({ ...good, chip: 'trust_list_missing' }), 'pictures', 'a chip nobody could judge changes nothing'); assert.deepEqual(why({}).length > 5, true, 'an empty report proves nothing');
  for (const [k, code] of [[{ camera: false }, 'not_camera'], [{ history: true }, 'history'], [{ warned: true }, 'warning']] as Array<[Partial<DocCase>, string]>) assert.deepEqual(why(good, { ...kase, ...k }), [code]);
  assert.equal(why({ ...good, nameFits: false, legalName: null }, { ...kase, wantsIdentity: false }), 'pictures', 'only the age: the name is not looked at');
});
test('a genuine chip needs neither the camera nor the page, but the face, the name, 18 and an account without doubts', () => {
  assert.equal(why({ ...chip, lines: 'unclear', source: 'none', printed: null, portrait: 'poor', stateSame: undefined, kindSame: undefined, chipSame: null }, { ...kase, camera: false }), 'chip');
  for (const [c, code] of [[{ chipFace: 'unsure' }, 'face_unclear'], [{ chipFace: 'none' }, 'face_unclear'], [{ chipSame: false }, 'chip_differs'], [{ chipExpired: true }, 'expired'], [{ chipOriginal: 'no' }, 'chip_copied'], [{ adult: false }, 'age_unclear'], [{ nameFits: false }, 'name_differs'], [{ usedElsewhere: true }, 'used_elsewhere']] as Array<[DocReport, string]>) assert.deepEqual(why({ ...chip, ...c }), [code]);
});
test('barcodes and pages without lines follow the same rules', () => {
  assert.equal(why({ ...good, source: 'barcode' }), 'pictures'); assert.deepEqual(why({ ...good, source: 'barcode', printed: null }), ['page_unclear'], 'the front has to agree with the barcode');
  const page: DocReport = { ...good, lines: 'none', source: 'page', printed: null, expired: false }; assert.equal(why(page), 'pictures');
  for (const [c, code] of [[{ expired: true }, 'expired'], [{ stateSame: false }, 'other_document'], [{ kindSame: false }, 'other_document'], [{ portrait: 'unsure' }, 'face_unclear'], [{ adult: false }, 'age_unclear'], [{ usedElsewhere: true }, 'used_elsewhere'], [{ nameFits: false }, 'name_differs']] as Array<[DocReport, string]>) assert.deepEqual(why({ ...page, ...c }), [code]);
  assert.deepEqual(why({ ...page, source: 'none' }), ['lines_unclear', 'page_unclear']); assert.deepEqual(why(page, { ...kase, camera: false }), ['not_camera']); assert.deepEqual(why(page, kase, 'chip'), ['no_chip']);
});
