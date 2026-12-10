import { createHash } from 'node:crypto';
import type { AuthPool } from '../../src/auth/service.ts';

export const sha = (t: string) => createHash('sha256').update(t).digest('hex');
export const U1 = '00000000-0000-4000-8000-000000000001', U2 = '00000000-0000-4000-8000-000000000002';
export const T = (n: number) => `tokenTOKENtoken${String(n).padStart(2, '0')}abcdefghijklmnopqrstuvwxyz0123456789`; // 20..200 chars, token-shaped
export const WEB = 'https://heyolora.com';

export type Fault = 'none' | 'revoke-down' | 'terminate-once' | 'terminate-always' | 'partial-update' | 'verify-down' | 'all-down' | 'push-delete-down' | 'commit-lost' | 'commit-fail';
export interface Push { user: string; value: string }
export interface Sess { hash: string; user: string; created: Date; revoked: Date | null }

/** An in-memory stand-in for the four statements the session code runs, with injectable faults. */
export function fakePool() {
  const sessions: Sess[] = []; const devices: Push[] = [], webs: Push[] = []; const state = { fault: 'none' as Fault, updateCalls: 0 };
  const add = (token: string, user: string) => sessions.push({ hash: sha(token), user, created: new Date(Date.now() - 60_000), revoked: null });
  const live = (user?: string) => sessions.filter((s) => s.revoked === null && (user === undefined || s.user === user));
  const query = async (sql: string, params: unknown[] = []) => {
    if (state.fault === 'all-down') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const isUpdate = /^\s*UPDATE auth_sessions/.test(sql);
    if (isUpdate) {
      state.updateCalls++;
      if (state.fault === 'revoke-down') throw Object.assign(new Error('the database system is shutting down'), { code: '57P03' });
      if (state.fault === 'terminate-always') throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
      if (state.fault === 'terminate-once') { state.fault = 'none'; throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }); }
    }
    if (/^\s*SELECT s\.user_id/.test(sql)) { const s = sessions.find((x) => x.hash === params[0] && x.revoked === null); return { rows: s ? [{ user_id: s.user }] : [] }; }
    if (isUpdate && /WHERE token_hash/.test(sql)) { const hit = sessions.filter((x) => x.hash === params[0] && x.revoked === null); const at = new Date(); hit.forEach((x) => { x.revoked = at; }); return { rows: hit.map(() => ({ id: 'x' })) }; }
    if (isUpdate && /WHERE user_id/.test(sql)) {
      let hit = sessions.filter((x) => x.user === params[0] && x.revoked === null);
      if (state.fault === 'partial-update') hit = hit.slice(0, 1); // a statement that revoked only some of the rows
      const at = new Date(); hit.forEach((x) => { x.revoked = at; });
      return { rows: hit.map(() => ({ id: 'x', revoked_at: at })) };
    }
    if (/SELECT count\(\*\)/.test(sql)) {
      if (state.fault === 'verify-down') throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
      const at = params[1] as Date | null;
      return { rows: [{ n: sessions.filter((x) => x.user === params[0] && x.revoked === null && (at === null || x.created <= at)).length }] };
    }
    throw new Error('unexpected SQL in test: ' + sql.slice(0, 60));
  };
  // A transaction buffers its writes and applies them on COMMIT; ROLLBACK (or a failure before COMMIT) discards them. 'commit-lost' applies the commit and then loses the reply.
  const connect = async () => {
    let tx: { dev: Push[]; web: Push[]; revokeAt: Date | null; hashes: string[]; users: string[] } | null = null; let broken = false;
    const q = async (sql: string, params: unknown[] = []) => {
      if (state.fault === 'all-down') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      if (/^BEGIN/.test(sql)) { tx = { dev: [], web: [], revokeAt: null, hashes: [], users: [] }; return { rows: [] }; }
      if (/^ROLLBACK/.test(sql)) { tx = null; return { rows: [] }; }
      if (/^COMMIT/.test(sql)) {
        if (state.fault === 'commit-fail') { tx = null; throw Object.assign(new Error('could not serialize'), { code: '40001' }); }
        const t = tx!; tx = null;
        for (const d of t.dev) { const i = devices.findIndex((x) => x.user === d.user && x.value === d.value); if (i >= 0) devices.splice(i, 1); }
        for (const w of t.web) { const i = webs.findIndex((x) => x.user === w.user && x.value === w.value); if (i >= 0) webs.splice(i, 1); }
        for (const x of sessions) if (x.revoked === null && (t.hashes.includes(x.hash) || t.users.includes(x.user))) x.revoked = t.revokeAt;
        if (state.fault === 'commit-lost') { state.fault = 'none'; broken = true; throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }); }
        return { rows: [] };
      }
      if (/FOR UPDATE/.test(sql)) { const x = sessions.find((y) => y.hash === params[0]); return { rows: x ? [{ user_id: x.user }] : [] }; }
      if (/^DELETE FROM device_tokens/.test(sql)) {
        if (state.fault === 'push-delete-down') throw Object.assign(new Error('the database system is shutting down'), { code: '57P03' });
        if (params.length === 2) tx!.dev.push({ user: String(params[0]), value: String(params[1]) }); else devices.filter((d) => d.user === params[0]).forEach((d) => tx!.dev.push(d)); return { rows: [] };
      }
      if (/^DELETE FROM web_push_subscriptions/.test(sql)) { if (params.length === 2) tx!.web.push({ user: String(params[0]), value: String(params[1]) }); else webs.filter((d) => d.user === params[0]).forEach((d) => tx!.web.push(d)); return { rows: [] }; }
      if (/^\s*UPDATE auth_sessions/.test(sql)) {
        state.updateCalls++;
        if (state.fault === 'revoke-down') throw Object.assign(new Error('the database system is shutting down'), { code: '57P03' });
        if (state.fault === 'terminate-always') throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
        if (state.fault === 'terminate-once') { state.fault = 'none'; throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }); }
        const at = new Date(); tx!.revokeAt = at;
        if (/WHERE token_hash/.test(sql)) { tx!.hashes.push(String(params[0])); return { rows: [] }; }
        let hit = sessions.filter((x) => x.user === params[0] && x.revoked === null);
        if (state.fault === 'partial-update') hit = hit.slice(0, 1);
        tx!.users.push(String(params[0])); if (state.fault === 'partial-update') { tx!.users = []; tx!.hashes.push(...hit.map((h) => h.hash)); }
        return { rows: hit.map(() => ({ id: 'x', revoked_at: at })) };
      }
      throw new Error('unexpected SQL in transaction test: ' + sql.slice(0, 60));
    };
    return { query: q, release: (_e?: unknown) => { void broken; } };
  };
  const pool = { query, connect } as unknown as AuthPool;
  const addDevice = (user: string, value: string) => devices.push({ user, value });
  const addWeb = (user: string, value: string) => webs.push({ user, value });
  return { pool, state, add, live, sessions, devices, webs, addDevice, addWeb };
}

