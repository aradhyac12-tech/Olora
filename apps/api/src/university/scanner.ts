// Malware-scanner adapter for university evidence. The ONLY thing that may mark evidence clean is a verdict from a real scanner returned through this interface.
// Nothing here guesses, defaults to clean, or accepts a result from a client. With no scanner configured the adapter says so, and evidence stays quarantined (fail closed).
import net from 'node:net';
import { MAX_EVIDENCE_BYTES } from './evidence.ts';

export type ScanVerdict =
  | { kind: 'clean'; engine: string; version: string }
  | { kind: 'infected'; engine: string; version: string; signature: string }
  | { kind: 'error'; engine: string; version: string | null; code: string; retryable: boolean };
export interface ScannerStatus { ok: boolean; engine: string; version: string | null; code?: string }
export interface ScannerAdapter {
  readonly name: string;
  /** Reachable and answering right now. Called before any evidence is claimed. */
  available(): Promise<ScannerStatus>;
  scan(bytes: Uint8Array, opts: { timeoutMs: number }): Promise<ScanVerdict>;
}
export const SCAN_MAX_BYTES = MAX_EVIDENCE_BYTES;

/** No scanner configured. Never returns clean. */
export class UnavailableScanner implements ScannerAdapter {
  readonly name = 'none';
  async available(): Promise<ScannerStatus> { return { ok: false, engine: 'none', version: null, code: 'scanner_not_configured' }; }
  async scan(): Promise<ScanVerdict> { return { kind: 'error', engine: 'none', version: null, code: 'scanner_not_configured', retryable: true }; }
}

/** ClamAV through clamd's documented TCP protocol (VERSION, INSTREAM). Needs a clamd you run (docs/PHASE4_UNIVERSITY_EVIDENCE_SECURITY.md). */
export class ClamdScanner implements ScannerAdapter {
  readonly name = 'clamd';
  private readonly host: string; private readonly port: number; private ver: string | null = null;
  constructor(host: string, port: number) { this.host = host; this.port = port; }
  private talk(send: (s: net.Socket) => void, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port: this.port }); const chunks: Buffer[] = []; let done = false;
      const end = (err: Error | null, out?: string) => { if (done) return; done = true; s.destroy(); err ? reject(err) : resolve(out ?? ''); };
      s.setTimeout(timeoutMs, () => end(Object.assign(new Error('timeout'), { code: 'scan_timeout' })));
      s.on('error', (e) => end(Object.assign(e, { code: (e as { code?: string }).code ?? 'scanner_unreachable' })));
      s.on('data', (d) => chunks.push(d)); s.on('end', () => end(null, Buffer.concat(chunks).toString('utf8')));
      s.on('connect', () => send(s));
    });
  }
  async available(): Promise<ScannerStatus> {
    try { const r = (await this.talk((s) => s.write('zVERSION\0'), 3000)).replace(/\0/g, '').trim(); if (!/^ClamAV /.test(r)) return { ok: false, engine: 'clamd', version: null, code: 'scanner_bad_reply' }; this.ver = r; return { ok: true, engine: 'clamd', version: r }; }
    catch (e) { return { ok: false, engine: 'clamd', version: null, code: (e as { code?: string }).code ?? 'scanner_unreachable' }; }
  }
  async scan(bytes: Uint8Array, opts: { timeoutMs: number }): Promise<ScanVerdict> {
    if (bytes.length > SCAN_MAX_BYTES) return { kind: 'error', engine: 'clamd', version: this.ver, code: 'file_too_large', retryable: false };
    try {
      const reply = (await this.talk((s) => {
        s.write('zINSTREAM\0');
        for (let i = 0; i < bytes.length; i += 65536) { const part = Buffer.from(bytes.subarray(i, i + 65536)); const len = Buffer.alloc(4); len.writeUInt32BE(part.length); s.write(len); s.write(part); }
        s.write(Buffer.alloc(4)); // zero-length chunk ends the stream
      }, opts.timeoutMs)).replace(/\0/g, '').trim();
      const v = this.ver ?? 'unknown';
      if (/^stream: OK$/.test(reply)) return { kind: 'clean', engine: 'clamd', version: v };
      const hit = /^stream: (.{1,150}) FOUND$/.exec(reply); if (hit) return { kind: 'infected', engine: 'clamd', version: v, signature: hit[1]! };
      return { kind: 'error', engine: 'clamd', version: v, code: /size limit/i.test(reply) ? 'file_too_large' : 'scanner_bad_reply', retryable: !/size limit/i.test(reply) };
    } catch (e) { return { kind: 'error', engine: 'clamd', version: this.ver, code: (e as { code?: string }).code === 'scan_timeout' ? 'scan_timeout' : 'scanner_unreachable', retryable: true }; }
  }
}

/** Evidence is only ever sent to a scanner on a private network: loopback, RFC 1918 / link-local / unique-local addresses, or a name that cannot be public (no dot, or .internal / .local / .svc / .cluster.local).
 *  A public address is refused in production unless an operator sets CLAMD_ALLOW_PUBLIC_HOST=1 (documented as unsafe: clamd has no authentication or encryption). */
export function isPrivateScannerHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) { const [a, b] = [Number(v4[1]), Number(v4[2])]; if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return false; return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254); }
  if (h.includes(':')) return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h);
  if (h === 'localhost') return true;
  return !h.includes('.') || /\.(internal|local|svc|cluster\.local)$/.test(h);
}

export function scannerFromEnv(env: Record<string, string | undefined>): { scanner: ScannerAdapter; problem?: string } {
  const mode = (env.EVIDENCE_SCANNER ?? 'none').trim().toLowerCase();
  if (mode === 'none' || mode === '') return { scanner: new UnavailableScanner() };
  if (mode === 'clamd') {
    const host = (env.CLAMD_HOST ?? '').trim(), port = Number(env.CLAMD_PORT ?? '3310');
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { scanner: new UnavailableScanner(), problem: 'EVIDENCE_SCANNER=clamd needs CLAMD_HOST and a valid CLAMD_PORT' };
    if (env.NODE_ENV === 'production' && env.CLAMD_ALLOW_PUBLIC_HOST !== '1' && !isPrivateScannerHost(host)) return { scanner: new UnavailableScanner(), problem: `CLAMD_HOST "${host}" is not a private address. Evidence must only be sent to a scanner on a private network (clamd is unauthenticated and unencrypted).` };
    return { scanner: new ClamdScanner(host, port) };
  }
  return { scanner: new UnavailableScanner(), problem: 'EVIDENCE_SCANNER must be none or clamd' };
}

type MonLog = { warn(m: string, f?: Record<string, unknown>): void; error(m: string, f?: Record<string, unknown>): void; info(m: string, f?: Record<string, unknown>): void };
/** Turns a stream of "scanner up / down" observations into a small, non-flooding set of log lines: `scanner.down` (warn, once), `scanner.outage` (error: ALERT ON THIS) once the outage has lasted
 *  `outageAfterMs`, repeated at most every `remindMs`, and `scanner.recovered` (info) once. Pure of timers so it can be tested. */
export function makeScannerMonitor(log: MonLog, o: { outageAfterMs?: number; remindMs?: number } = {}, now: () => number = Date.now) {
  const after = o.outageAfterMs ?? 10 * 60_000, remind = o.remindMs ?? 30 * 60_000; let since: number | null = null, alerted = 0, warned = false;
  return (up: boolean, code?: string): void => {
    const t = now();
    if (up) { if (since !== null) log.info('scanner.recovered', { downSeconds: Math.round((t - since) / 1000) }); since = null; alerted = 0; warned = false; return; }
    if (since === null) since = t;
    if (!warned) { warned = true; log.warn('scanner.down', { code: code ?? null }); }
    if (t - since >= after && (alerted === 0 || t - alerted >= remind)) { alerted = t; log.error('scanner.outage', { code: code ?? null, downSeconds: Math.round((t - since) / 1000), effect: 'uploaded evidence stays quarantined; nothing can be reviewed' }); }
  };
}
