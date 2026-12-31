// Phase 2G: technical terms, aliases, punctuation and whole-token matching. Pure functions: no database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { words, expandedTerms, hasTerm, hasAny, normText } from '../src/discovery/terms.ts';
import { tokens, NEEDS } from '../src/discovery/opportunities.ts';

test('short technical terms are kept, ordinary short words are not', () => {
  for (const t of ['AI', 'ML', 'UX', 'UI', 'C', 'Go', 'JS', 'SQL', 'API', 'AR', 'VR', 'NLP']) assert.deepEqual(words(t), [t.toLowerCase()], t);
  assert.deepEqual(words('to be or is it an'), [], 'filler stays out');
  assert.deepEqual(words('looking for a UX designer'), ['ux', 'designer'].filter((x) => x !== 'looking'));
});

test('punctuation in technical terms survives', () => {
  assert.deepEqual(words('C++ and C# developer'), ['c++', 'c#', 'developer']);
  assert.deepEqual(words('.NET, Node.js.'), ['.net', 'node.js']);
  assert.deepEqual(words('F# (functional)'), ['f#', 'functional']);
  assert.deepEqual(words('c++.'), ['c++'], 'a sentence-ending dot is dropped');
  assert.deepEqual(words('++stray# ##'), ['stray'], 'stray + and # are dropped');
});

test('whole-token matching: "art" does not match "cartography"; phrases match as phrases', () => {
  assert.equal(hasTerm('Cartography and maps', 'art'), false);
  assert.equal(hasTerm('Art, design', 'art'), true);
  assert.equal(hasTerm('I teach C++ at university', 'c++'), true);
  assert.equal(hasTerm('Learning Go.', 'go'), true);
  assert.equal(hasTerm('Going places', 'go'), false);
  assert.equal(hasTerm('machine learning engineer', 'machine learning'), true);
  assert.equal(hasTerm('machine-learning engineer', 'machine learning'), true, 'hyphen is a separator');
  assert.equal(hasTerm('Sales and AI', 'ai'), true);
  assert.equal(hasTerm('Said hello', 'ai'), false);
  assert.equal(hasTerm('.NET developer', '.net'), true);
  assert.equal(hasTerm('Internet', '.net'), false);
});

test('case-insensitive and Unicode-aware (letters of any script are kept)', () => {
  assert.equal(hasTerm('CAFÉ owner', 'café'), true);
  assert.equal(hasTerm('Москва', 'москва'), true);
  assert.equal(normText('ＡＩ  Research'), 'ai research', 'NFKC folds full-width letters');
  assert.deepEqual(words('数据 科学'), ['数据', '科学']);
});

test('aliases are explicit and two-way', () => {
  const t = expandedTerms('ML');
  assert.ok(t.includes('ml') && t.includes('machine learning'));
  assert.ok(expandedTerms('machine learning engineer').includes('ml'), 'a phrase in the query reaches its short form');
  assert.ok(expandedTerms('js').includes('javascript'));
  assert.ok(expandedTerms('golang').includes('go'));
  assert.ok(expandedTerms('C#').includes('csharp'));
  assert.ok(!expandedTerms('art').includes('ai'), 'unrelated words get no alias');
  assert.ok(expandedTerms('ai ml ux ui js ts qa vr ar nlp sql api c go', 8, 40).length <= 40);
});

test('hasAny with aliases finds the person who wrote the long form', () => {
  assert.equal(hasAny('Works on machine learning', expandedTerms('ML')), true);
  assert.equal(hasAny('Works on mail', expandedTerms('ML')), false);
});

test('tokens() keeps its old contract (max 8, de-duplicated) and the need lists are whole words', () => {
  assert.equal(tokens('a b c d e f g h i j k l m n o p').length <= 8, true);
  assert.deepEqual(tokens('React react REACT'), ['react']);
  for (const list of Object.values(NEEDS)) for (const w of list) assert.ok(!/ate$|ive$/.test(w) || w.length > 4, w);
  assert.ok((NEEDS.collaboration as readonly string[]).includes('collaborate') && !(NEEDS.collaboration as readonly string[]).includes('collaborat'), 'stems were replaced by whole words');
});

test('normText matches the shared fixture (the SAME fixture is run against PostgreSQL wcim_norm_text in tests/pg/normalize.parity.integration.test.ts)', async () => {
  const { readFileSync } = await import('node:fs');
  const cases = JSON.parse(readFileSync(new URL('./fixtures/norm-cases.json', import.meta.url), 'utf8')) as Array<[string, string]>;
  assert.ok(cases.length >= 15);
  for (const [input, expected] of cases) assert.equal(normText(input), expected, JSON.stringify(input));
});
