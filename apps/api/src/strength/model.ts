// Connection strength and introduction chance: a small, transparent, deterministic model. No machine learning, no hidden inputs.
//
// WHAT THE RESEARCH SAYS (see docs/CONNECTION_STRENGTH.md): tie strength is several things at once (Granovetter 1973: time, intimacy, intensity, reciprocal services; Gilbert and Karahalios 2009 found
// seven dimensions and that simple proxies such as mutual friends, recency, reciprocity and frequency do much of the work). An introduction lands when the introducer has a strong, current relationship
// with BOTH people and is willing to spend it. So the model has two layers:
//   1. edgeStrength(): how close two people are, from things OLOra really records. It is "how close", not "how useful": weak ties are often the most valuable for new opportunities
//      (Rajkumar et al., Science 2022: an inverted U), which is why a "New" tie is shown plainly and never as bad.
//   2. routeChance(): how likely THIS introduction is to go through: your tie with the connector, the connector's record of handling introductions, how well the connector knows the target,
//      and how often the target accepts. It is an estimate, not a promise.
// Every number is a plain weight below. They are starting values from the literature, NOT yet fitted to OLOra outcomes: every created request stores its estimate (route_estimates) so they can be
// calibrated once there are outcomes to compare against.

export interface TieSignals {
  /** Days since the connection was confirmed by both people (null if unknown). */
  ageDays: number | null;
  /** Declared type of the connection (family, classmate, colleague, community_member, acquaintance, ...). Self-declared, so it is only a prior. */
  type: string | null;
  /** Evidence on the connection: an identity-verified link between them. */
  identityLink: boolean;
  /** They met in person with Tap (both confirmed). */
  metInPerson: boolean;
  /** Confirmed connections both people have. */
  mutuals: number;
  /** Communities and universities both people list and show. */
  sharedContexts: number;
  /** Introductions between the two of them (as asker and introducer, either way) that were accepted. */
  introAccepted: number;
  /** Introductions between them whose outcome someone marked "we connected". */
  introConnected: number;
}
export interface NodeSignals {
  /** As an introducer: requests that reached them, how many they agreed to pass on, and the median hours to answer (null if none answered). */
  received: number; agreed: number; medianHours: number | null;
  /** As a target: introductions that reached them for a decision, and how many they accepted. */
  decided: number; accepted: number;
  identityChecked: boolean; emailConfirmed: boolean;
}
export type StrengthBand = 'new' | 'building' | 'established' | 'close';
export type ChanceBand = 'good' | 'fair' | 'low';
export interface Strength { score: number; band: StrengthBand; reasons: string[] }

const sat = (x: number, k: number): number => 1 - Math.exp(-Math.max(0, x) / k); // saturating 0..1: each extra unit counts less
const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
const r2 = (v: number): number => Math.round(v * 100) / 100;
export const TYPE_PRIOR: Record<string, number> = { family: 0.9, classmate: 0.6, colleague: 0.6, community_member: 0.4, acquaintance: 0.3, imported: 0.15, one_sided: 0.1, social_follow: 0.1 };
export const W_EDGE = { duration: 0.2, type: 0.15, mutuals: 0.2, corroboration: 0.15, context: 0.1, history: 0.2 } as const;

export function strengthBand(score: number): StrengthBand { return score < 0.2 ? 'new' : score < 0.45 ? 'building' : score < 0.7 ? 'established' : 'close'; }
export const BAND_LABEL: Record<StrengthBand, string> = { new: 'New connection', building: 'Building', established: 'Established', close: 'Close' };

function duration(days: number): string { return days < 14 ? 'Connected recently' : days < 60 ? 'Connected about ' + Math.round(days / 7) + ' weeks ago' : days < 700 ? 'Connected ' + Math.round(days / 30) + ' months ago' : 'Connected ' + (Math.round(days / 36.5) / 10).toFixed(1).replace(/\.0$/, '') + ' years ago'; }

/** How close two people are, from what OLOra records. `reasons` explain it in plain words (shown only to a person about their OWN connections). */
export function edgeStrength(s: TieSignals): Strength {
  const parts = {
    duration: s.ageDays === null ? 0 : sat(s.ageDays, 540),
    type: s.type ? (TYPE_PRIOR[s.type] ?? 0.2) : 0.2,
    mutuals: sat(s.mutuals, 4),
    corroboration: clamp((s.metInPerson ? 0.7 : 0) + (s.identityLink ? 0.3 : 0)),
    context: sat(s.sharedContexts, 1.5),
    history: clamp(sat(s.introAccepted, 2) * 0.6 + sat(s.introConnected, 1.5) * 0.4),
  };
  const score = r2(clamp(Object.entries(W_EDGE).reduce((a, [k, w]) => a + w * parts[k as keyof typeof parts], 0)));
  const reasons: string[] = [];
  if (s.ageDays !== null) reasons.push(duration(s.ageDays));
  if (s.type && s.type !== 'imported') reasons.push('You described it as: ' + s.type.replace('_', ' '));
  if (s.metInPerson) reasons.push('You met in person with Tap');
  if (s.identityLink) reasons.push('The link was backed by a verified identity');
  if (s.mutuals > 0) reasons.push(s.mutuals === 1 ? '1 person in common' : s.mutuals + ' people in common');
  if (s.sharedContexts > 0) reasons.push(s.sharedContexts === 1 ? 'A community or university in common' : s.sharedContexts + ' communities or universities in common');
  if (s.introAccepted > 0) reasons.push(s.introAccepted === 1 ? 'One introduction between you went through' : s.introAccepted + ' introductions between you went through');
  return { score, band: strengthBand(score), reasons };
}

/** How dependable a person is as an introducer, 0..1. A small record is pulled towards a neutral prior so one answer never decides it. */
export function reliability(n: NodeSignals): number {
  const accept = (n.agreed + 1.2) / (n.received + 2);
  const resp = n.medianHours === null ? 0.6 : n.medianHours <= 24 ? 1 : n.medianHours <= 72 ? 0.7 : n.medianHours <= 168 ? 0.45 : 0.25;
  const ver = n.identityChecked ? 1 : n.emailConfirmed ? 0.6 : 0.2;
  return r2(0.65 * accept + 0.25 * resp + 0.1 * ver);
}
export function responsiveness(n: NodeSignals): string {
  return n.medianHours === null ? 'Has not handled introductions yet' : n.medianHours <= 24 ? 'Usually answers within a day' : n.medianHours <= 72 ? 'Usually answers within three days' : 'Can take a week or more to answer';
}
/** How often a person says yes when an introduction reaches them, 0..1 (neutral prior until there is a record). */
export function openness(n: NodeSignals): number { return r2((n.accepted + 1.2) / (n.decided + 2)); }

export interface RouteChance { score: number; band: ChanceBand }
export const chanceBand = (score: number): ChanceBand => (score >= 0.5 ? 'good' : score >= 0.3 ? 'fair' : 'low');
/** Chance that an introduction through this connector goes through: the connector agrees, then the target agrees. */
export function routeChance(i: { you: number; connector: NodeSignals; connectorTarget: number; target: NodeSignals; youTargetMutuals: number }): RouteChance {
  const pc = 0.25 + 0.75 * (0.6 * i.you + 0.4 * reliability(i.connector));
  const pt = 0.25 + 0.75 * (0.5 * i.connectorTarget + 0.3 * openness(i.target) + 0.2 * sat(i.youTargetMutuals, 3));
  const score = r2(clamp(pc * pt));
  return { score, band: chanceBand(score) };
}
export const CHANCE_LABEL: Record<ChanceBand, string> = { good: 'Good chance', fair: 'Fair chance', low: 'Lower chance' };
