// Screenshot capture (not a pass/fail journey): every reviewed state at six widths in light and dark, from the real app with real data.
// Files: <shots>/<state>-<width>-<scheme>.png. Run with E2E_ONLY=shots.
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
const sql = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-t', '-A', '-c', q]).toString().trim();
async function join(key, display, uname) {
  const p = await t.person(key); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const ask = async (p, uname, note) => {
  await t.lookup(p, uname); await t.click(p, 'Yes, this is them'); await t.click(p, 'Request introduction'); await p.page.click('button[data-do=ask]'); await p.page.waitForSelector('#composeForm');
  await p.page.fill('#ms', note); await p.page.click('#composeForm button[type=submit]'); await t.see(p, 'Request sent');
};
const answer = async (p, act) => { await p.page.reload(); await t.tab(p, 'Introduction'); await p.page.waitForSelector(`button[data-act=${act}]`); await p.page.click(`button[data-act=${act}]`); if (await p.page.locator('dialog.sheet button[data-sheet=yes]').count()) await t.yes(p); await p.page.waitForTimeout(500); };
const WIDTHS = [[320, 700], [360, 780], [390, 844], [430, 900], [768, 1024], [1280, 900]];
const each = async (p, states) => {
  for (const scheme of ['light', 'dark']) for (const [w, h] of WIDTHS) {
    await p.page.setViewportSize({ width: w, height: h }); await p.page.emulateMedia({ colorScheme: scheme });
    for (const [name, go] of states) { await go(p); await p.page.screenshot({ path: `${t.shots}/${name}-${w}-${scheme}.png`, fullPage: true }); }
  }
};
const home = async (p) => { await t.tab(p, 'Home'); await p.page.waitForSelector('.home-moment'); await p.page.waitForFunction(() => document.querySelector('.home-moment')?.getAttribute('data-mood') !== 'loading'); await p.page.waitForTimeout(500); };

// ---- a brand-new account: empty Home and empty Connections
const newbie = await t.person('shotnew'); await t.register(newbie, 'Nia Newcomer', 'shot.new'); await t.confirmEmail(newbie);
await each(newbie, [['home-empty', home], ['connections-empty', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForTimeout(600); }], ['introduction-empty', async (p) => { await t.tab(p, 'Introduction'); await p.page.waitForTimeout(400); }]]);

// ---- a populated network
const ana = await join('shotana', 'Ana Rivera', 'shot.ana'), bo = await join('shotbo', 'Bo Lindqvist', 'shot.bo'), cy = await join('shotcy', 'Cy Okafor', 'shot.cy'), dee = await join('shotdee', 'Dee Nakamura', 'shot.dee'), eli = await join('shotel', 'Eli Haas', 'shot.eli');
await connect(ana, bo); await connect(bo, cy); await connect(bo, eli); await connect(dee, ana);
// a verified affiliation for Ana, so the Trust Center has dated evidence to show
const inst = sql(`INSERT INTO institutions (name, type) VALUES ('Example University', 'university') RETURNING id`).split('\n')[0];
sql(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, is_visible, verified_at, expires_at) SELECT id, '${inst}', 'student', 'admin_confirmation', 'verified', true, now() - interval '20 days', now() + interval '340 days' FROM users WHERE username = 'shot.ana'`);
await ask(dee, 'shot.bo', 'Hello Bo, Ana knows us both and I would value a short chat.'); // Ana is the connector: a request waits for her answer
const common = [
  ['home-waiting', home],
  ['connections', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.waitForTimeout(700); }],
  ['find-people', async (p) => { await t.tab(p, 'Discover'); await p.page.waitForSelector('#findForm'); await p.page.waitForSelector('[aria-label="Everyone on Olora"] .result'); await p.page.waitForTimeout(300); }],
  ['search-results', async (p) => { await t.tab(p, 'Discover'); await p.page.fill('#un', 'Eli'); await p.page.click('#findForm button[type=submit]'); await p.page.waitForSelector('.pgrid .pcard, .card .empty'); await p.page.waitForTimeout(300); }],
  ['person-preview', async (p) => { await t.lookup(p, 'shot.eli'); await t.click(p, 'Yes, this is them'); await p.page.waitForTimeout(500); }],
  ['more-ways', async (p) => { await t.tab(p, 'Connections'); await t.moreWays(p); }],
  ['introduction-pending', async (p) => { await t.tab(p, 'Introduction'); await p.page.waitForSelector('[data-intro]'); await p.page.waitForTimeout(300); }],
  ['profile', async (p) => { await t.tab(p, 'Profile'); await p.page.waitForTimeout(300); }],
  ['edit-profile', async (p) => { await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Edit profile")'); await p.page.waitForSelector('#pn'); }],
  ['trust-overview', async (p) => { await t.trust(p); await p.page.waitForTimeout(400); }],
  ['trust-evidence', async (p) => { await t.trust(p); await p.page.waitForSelector('article.card:has-text("Example University")'); await p.page.locator('article.card:has-text("Example University")').scrollIntoViewIfNeeded(); }],
  ['trust-community', async (p) => { await t.trust(p, 'Verification'); await p.page.waitForTimeout(300); }],
  ['privacy', async (p) => { await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await p.page.waitForSelector('input[data-k=discoverable]'); }],
];
const orbStates = [
  ['orb-all', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.click('.orbmodes button:has-text("All connections")'); await p.page.waitForTimeout(600); }],
  ['orb-selected', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.click('.orbmodes button:has-text("All connections")'); await p.page.focus('.orb-canvas'); await p.page.keyboard.press('ArrowRight'); await p.page.waitForTimeout(900); }],
  ['orb-recent', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.click('.orbmodes button:has-text("Recently connected")'); await p.page.waitForTimeout(700); }],
  ['orb-timeline', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.click('.orbmodes button:has-text("Connection timeline")'); await p.page.waitForTimeout(700); }],
  ['orb-list', async (p) => { await t.tab(p, 'Connections'); await p.page.waitForSelector('.orb-canvas'); await p.page.click('.orbmodes button:has-text("All connections")'); if (!(await p.page.locator('#orbList[open]').count())) await p.page.click('#orbList > summary'); await p.page.waitForTimeout(300); }],
];
await each(ana, common);
// Ana answers: she passes Dee's request on (Bo then declines it), and later asks for two introductions of her own: one is declined, one is completed
await answer(ana, 'connector_accept'); await answer(bo, 'target_decline');
await ask(ana, 'shot.cy', 'Hello Cy, I would like to learn about your work.'); await answer(bo, 'connector_decline');
await ask(ana, 'shot.eli', 'Hello Eli, Bo suggested we should meet.'); await answer(bo, 'connector_accept'); await answer(eli, 'target_accept');
const intro = (name, filter) => [name, async (p) => { await t.tab(p, 'Introduction'); await p.page.waitForSelector('[data-intro]'); if (filter) await t.click(p, filter); await p.page.waitForTimeout(400); }];
await each(ana, [['home-active', home], intro('introduction-all', null), intro('introduction-declined', 'Declined or expired'), intro('introduction-completed', 'Completed'), ...orbStates]);
await t.stop(); console.log('E2E shots PASSED');
