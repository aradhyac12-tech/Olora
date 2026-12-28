// The API's side of the picture worker: one job at a time, a short queue, a time limit, and a process that is started when needed and stopped when idle.
import { fork, type ChildProcess } from 'node:child_process';
import { setPriority } from 'node:os';
import type { LiveFacts } from '../trust/checks/decide.ts';
import type { Printed } from '../trust/checks/printed.ts';
import type { Ymd } from '../trust/idv/age.ts';
import type { Cut, Prepared } from './prepare.ts';
/** What this kind of document has to read. */
export interface DocumentParts { lines: boolean; barcode: boolean }
interface ReadAnswer { readable: boolean; text: string; barcode: string | null; dates: Ymd[]; printed: Printed | null; colourless: boolean; sidesAlike: boolean; linesInFront: boolean; page: string[] }

export interface DocumentFacts { readable: boolean; /** What was read from the printed lines. Used at once and never stored or logged. */ text: string; /** The barcode's text, treated the same way. */ barcode?: string | null; /** Dates seen in the printed text when there were no lines. */ dates?: Ymd[]; /** Two readings of such a page. Used at once and never stored or logged. */ page?: string[]; portrait: boolean; toSelfie: number | null; /** The printed photo is too small, blurred, dark or shiny to tell two people apart. */ portraitPoor?: boolean; /** Was each value from the lines also found in the other printed text? Null when the lines were not read. */ printed?: Printed | null; /** Many passports repeat the photo, small and faint. 'yes': a second face was found and is the same. 'look': found, but the computer cannot say. */ secondPhoto?: 'yes' | 'look' | 'none'; /** Do the tilted pictures show the same printed photo? */ tilted?: 'yes' | 'look' | 'none'; /** Hardly any colour: perhaps a copy. */ colourless?: boolean; /** Front and back look like the same picture. */ sidesAlike?: boolean; /** The lines that belong on the back were found on the front. */ linesInFront?: boolean }
export type LiveAnswer = LiveFacts & { /** Picture hash of the profile photo. */ otherHash: string | null };
export type Job = { id: number; kind: 'live'; frames: Uint8Array[]; other: Uint8Array | null } | { id: number; kind: 'read'; front: Uint8Array; back: Uint8Array | null; parts: DocumentParts } | { id: number; kind: 'compare'; front: Uint8Array; selfie: Uint8Array; tilts: Uint8Array[] } | { id: number; kind: 'chip'; photo: Uint8Array; selfie: Uint8Array } | { id: number; kind: 'prepare'; file: Uint8Array; turns: number; cut: Cut | null } | { id: number; kind: 'memory' };
export type Answer = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };
/** Anything that can look at pictures. Replace it to move the work to another machine. */
export interface Vision {
  readonly configured: boolean;
  live(frames: Uint8Array[], other: Uint8Array | null): Promise<LiveAnswer>;
  document(front: Uint8Array, back: Uint8Array | null, selfie: Uint8Array, tilts?: Uint8Array[], parts?: DocumentParts): Promise<DocumentFacts>;
  /** How alike the photo from a genuine passport chip and the live picture are. Null: could not be compared. */
  chip?(photo: Uint8Array, selfie: Uint8Array): Promise<number | null>;
  /** Opens a photograph of any supported kind and gives back one plain, upright JPEG. */
  prepare(file: Uint8Array, how: { turns: number; cut: Cut | null }): Promise<Prepared>;
}
export class VisionBusy extends Error { constructor() { super('busy'); this.name = 'VisionBusy'; } }
const no = async (): Promise<never> => { throw new Error('vision is off'); };
export const noVision: Vision = { configured: false, live: no, document: no, prepare: no };

const LIMIT_MS = 240_000, IDLE_MS = 15_000, QUEUE = 6; // a free server has a tenth of a processor
type Waiting = { job: Job; yes(v: unknown): void; bad(e: Error): void };
type NewJob = Job extends infer J ? J extends Job ? Omit<J, 'id'> : never : never;
export class LocalVision implements Vision {
  readonly configured = true;
  private child: ChildProcess | null = null; private loaded: 'faces' | 'reader' | 'opener' | null = null; private readonly queue: Waiting[] = []; private now: Waiting | null = null; private n = 0;
  private limit: NodeJS.Timeout | null = null; private idle: NodeJS.Timeout | null = null;
  live(frames: Uint8Array[], other: Uint8Array | null): Promise<LiveAnswer> { return this.ask({ kind: 'live', frames, other }) as Promise<LiveAnswer>; }
  /** Two jobs, two processes: the reader, the face models and the picture opener are never in memory together. */
  async document(front: Uint8Array, back: Uint8Array | null, selfie: Uint8Array, tilts: Uint8Array[] = [], parts: DocumentParts = { lines: true, barcode: false }): Promise<DocumentFacts> {
    const r = await this.ask({ kind: 'read', front, back, parts }) as ReadAnswer, c = await this.ask({ kind: 'compare', front, selfie, tilts }) as { portrait: boolean; toSelfie: number | null; portraitPoor: boolean; secondPhoto: 'yes' | 'look' | 'none'; tilted: 'yes' | 'look' | 'none' }; return { ...r, ...c };
  }
  async chip(photo: Uint8Array, selfie: Uint8Array): Promise<number | null> { return (await this.ask({ kind: 'chip', photo, selfie }) as { toSelfie: number | null }).toSelfie; }
  prepare(file: Uint8Array, how: { turns: number; cut: Cut | null }): Promise<Prepared> { return this.ask({ kind: 'prepare', file, ...how }) as Promise<Prepared>; }
  memory(): Promise<{ rss: number }> { return this.ask({ kind: 'memory' }) as Promise<{ rss: number }>; }
  stop(): void { if (this.idle) clearTimeout(this.idle); if (this.limit) clearTimeout(this.limit); const c = this.child; this.child = null; c?.kill('SIGKILL'); }
  private ask(job: NewJob): Promise<unknown> {
    if (this.queue.length >= QUEUE) return Promise.reject(new VisionBusy());
    return new Promise((yes, bad) => { this.queue.push({ job: { ...job, id: ++this.n } as Job, yes, bad }); this.next(); });
  }
  private next(): void {
    if (this.now || !this.queue.length) return; this.now = this.queue.shift()!; if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const kind = this.now.job.kind, needs = kind === 'read' ? 'reader' : kind === 'prepare' ? 'opener' : kind === 'memory' ? this.loaded : 'faces';
    if (this.child && this.loaded && needs !== this.loaded) this.stop();
    this.loaded = needs;
    if (!this.child) {
      const c = fork(new URL('./worker.ts', import.meta.url), [], { serialization: 'advanced', env: { NODE_ENV: 'production' }, execArgv: ['--max-old-space-size=96', '--optimize-for-size', '--single-threaded', '--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      if (c.pid) try { setPriority(c.pid, 10); } catch { /* the API still goes first where this is allowed */ }
      this.child = c; c.unref(); c.channel?.unref();
      c.on('message', (a: Answer) => { if (c === this.child && this.now?.job.id === a.id) this.end(a.ok ? null : new Error(a.error), a.ok ? a.value : null); });
      const gone = () => { if (c === this.child) { this.child = null; if (this.now) this.end(new Error('worker stopped'), null); } }; c.on('exit', gone); c.on('error', gone);
    }
    this.limit = setTimeout(() => { this.stop(); this.end(new Error('timeout'), null); }, LIMIT_MS); this.limit.unref();
    this.child.send(this.now.job, (e) => { if (e) { this.stop(); this.end(new Error('worker stopped'), null); } });
  }
  private end(e: Error | null, v: unknown): void {
    const w = this.now; this.now = null; if (this.limit) clearTimeout(this.limit); if (e) w?.bad(e); else w?.yes(v);
    if (this.queue.length) this.next(); else { this.idle = setTimeout(() => this.stop(), IDLE_MS); this.idle.unref(); }
  }
}
