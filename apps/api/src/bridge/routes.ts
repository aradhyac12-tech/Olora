// HTTP routes of conversations and activity proposals, added to the social route table (same authentication, gate and CSRF rules as every other route).
import { ConversationQuery, IdParams, MetBody, MuteBody, OpenConversationBody, ProposalBody, ProposalRespondBody, ReadUpToBody, SendMessageBody } from '../contracts/index.ts';
import { fromOut, fail, parse, type Route, type RouteRequest, type RouteResponse } from '../social/routes.ts';
import type { Out } from '../social/db.ts';
import type { BridgeService } from './service.ts';

type Hit = (key: string, max: number, windowMs: number) => Promise<RouteResponse | null>;
const MIN = 60_000;

export function bridgeRoutes(bridge: BridgeService, hit: Hit): Route[] {
  // Reading is polled while a conversation is open, so it has its own, wider budget than writing.
  const reads = (r: RouteRequest) => hit(`chatr:${r.userId}`, 120, MIN);
  const writes = (r: RouteRequest) => hit(`chatw:${r.userId}`, 60, MIN);
  const idOf = (r: RouteRequest): string | null => { const p = parse(IdParams, r.params); return p.ok ? p.data.id : null; };
  const answer = <T>(o: Out<T>, status = 200): RouteResponse => fromOut(o, status, (v) => v);

  return [
    { method: 'GET', path: '/v1/conversations', async handle(r) {
      const g = await reads(r); if (g) return g;
      return answer(await bridge.list(r.userId));
    } },
    { method: 'POST', path: '/v1/conversations', async handle(r) {
      const g = await writes(r); if (g) return g; const b = parse(OpenConversationBody, r.body); if (!b.ok) return b.res;
      const o = await bridge.open(r.userId, b.data);
      return answer(o, o.ok && o.value.created ? 201 : 200);
    } },
    { method: 'GET', path: '/v1/conversations/:id', async handle(r) {
      const g = await reads(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const q = parse(ConversationQuery, r.query); if (!q.ok) return q.res;
      return answer(await bridge.thread(r.userId, id, q.data));
    } },
    { method: 'POST', path: '/v1/conversations/:id/messages', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(SendMessageBody, r.body); if (!b.ok) return b.res;
      const o = await bridge.send(r.userId, id, b.data.clientId, b.data.body);
      return answer(o, o.ok && !o.value.duplicate ? 201 : 200);
    } },
    { method: 'POST', path: '/v1/conversations/:id/read', async handle(r) {
      const g = await reads(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(ReadUpToBody, r.body); if (!b.ok) return b.res;
      return answer(await bridge.read(r.userId, id, b.data.upTo));
    } },
    { method: 'PUT', path: '/v1/conversations/:id/mute', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(MuteBody, r.body); if (!b.ok) return b.res;
      return answer(await bridge.mute(r.userId, id, b.data.muted));
    } },
    { method: 'DELETE', path: '/v1/conversations/:id', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      return answer(await bridge.clear(r.userId, id));
    } },
    { method: 'POST', path: '/v1/conversations/:id/proposals', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(ProposalBody, r.body); if (!b.ok) return b.res;
      const o = await bridge.propose(r.userId, id, b.data);
      return answer(o, o.ok && !o.value.duplicate ? 201 : 200);
    } },
    { method: 'POST', path: '/v1/proposals/:id/respond', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(ProposalRespondBody, r.body); if (!b.ok) return b.res;
      return answer(await bridge.respond(r.userId, id, b.data));
    } },
    { method: 'POST', path: '/v1/proposals/:id/met', async handle(r) {
      const g = await writes(r); if (g) return g; const id = idOf(r); if (!id) return fail('NOT_FOUND');
      const b = parse(MetBody, r.body); if (!b.ok) return b.res;
      return answer(await bridge.met(r.userId, id, b.data.met));
    } },
  ];
}
