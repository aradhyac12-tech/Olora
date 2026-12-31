// Pure, explainable ordering of name-search results. Every point comes with a sentence the viewer can read.
// There is deliberately no input for popularity: no connection counts, view counts or mutual counts.
export interface Signals {
  exactUsername: boolean; nameMatch: 'exact' | 'starts' | 'word' | 'none'; sharedAffiliation: string | null; hasMutualConnection: boolean;
  routeAvailable: boolean; sharedCommunity: string | null; completeness: number /* 0..3: photo, headline, location */;
}
export function explain(s: Signals): { score: number; reasons: string[] } {
  let score = 0; const reasons: string[] = [];
  const add = (points: number, reason: string) => { score += points; reasons.push(reason); };
  if (s.exactUsername) add(1000, 'Username matches exactly');
  if (s.nameMatch === 'exact') add(400, 'Name matches exactly');
  else if (s.nameMatch === 'starts') add(250, 'Name starts with what you typed');
  else if (s.nameMatch === 'word') add(150, 'Part of the name matches');
  if (s.sharedCommunity) add(120, `Shows membership of ${s.sharedCommunity}, which you selected`);
  if (s.sharedAffiliation) add(25, `Lists the same university as you: ${s.sharedAffiliation}`); // a small nudge only, below every name, community, route and mutual signal
  if (s.routeAvailable) add(80, 'You may be able to ask for an introduction');
  if (s.hasMutualConnection) add(40, 'You have a connection in common');
  score += Math.max(0, Math.min(3, s.completeness)) * 5; // tie-breaker only; not presented as a reason
  return { score, reasons };
}
export function nameMatch(displayName: string, query: string): Signals['nameMatch'] {
  const n = displayName.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim(), q = query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (n === q) return 'exact';
  if (n.startsWith(q)) return 'starts';
  return n.includes(` ${q}`) ? 'word' : 'none';
}
export function rankResults<T extends { signals: Signals; displayName: string; username: string }>(items: T[]): Array<T & { reasons: string[] }> {
  return items.map((i) => ({ ...i, ...explain(i.signals) }))
    .sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName, 'en') || a.username.localeCompare(b.username, 'en'))
    .map(({ score: _score, ...rest }) => rest as unknown as T & { reasons: string[] });
}
