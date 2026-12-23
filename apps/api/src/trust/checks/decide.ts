// What the pictures mean. Pure rules over measurements, so every limit is in one place and can be tested. Measured evidence for the limits: docs/TRUST_CHECKS.md.
import { randomInt } from 'node:crypto';
export type Step = 'straight' | 'left' | 'right' | 'closer';
export const SAME_PERSON = 0.5;      // approve: every one of 223 different-person pairs scored below 0.36 and 29 of 30 same-person pairs above this
export const DIFFERENT_PERSON = 0.38; // below this the faces do not match; between the two nobody decides automatically
export const TURN = 0.12, NEARER = 1.25, MIN_EYES = 42, FRONT = 0.16;

/** Always starts and ends facing the camera; three movements between, never the same twice in a row. Twelve orders are possible, and each movement is revealed only after the one before was answered. */
export function newSteps(pick: (n: number) => number = randomInt): Step[] {
  const all: Step[] = ['left', 'right', 'closer'], mid: Step[] = [];
  while (mid.length < 3) { const s = all[pick(3)]!; if (s !== mid[mid.length - 1]) mid.push(s); }
  return ['straight', ...mid, 'straight'];
}
export interface FrameFacts { faces: number; yaw: number; eyes: number; light: number; contrast: number; sharp: number }
export interface LiveFacts { frames: FrameFacts[]; profile: FrameFacts | null; /** likeness of: first live picture and profile photo; first live picture and one turned picture; first and last live picture */ toProfile: number | null; toTurned: number | null; toLast: number | null }
/** One picture good enough to compare? A code the screen explains, or null. */
export function unusable(f: FrameFacts): string | null {
  if (f.faces === 0) return 'no_face'; if (f.faces > 1) return 'several_faces';
  if (f.eyes < MIN_EYES) return 'too_far'; if (f.light < 45) return 'too_dark'; if (f.light > 232 || f.contrast < 12) return 'bad_light'; if (f.sharp < 2) return 'blurred';
  return null;
}
/** Did a live person follow the movements? The turn is measured by the nose leaving the middle between the eyes, which a tilted photograph does not do. */
export function followed(steps: Step[], frames: FrameFacts[]): string | null {
  if (frames.length !== steps.length) return 'incomplete';
  for (const f of frames) { const u = unusable(f); if (u) return u; }
  const base = frames[0]!; if (Math.abs(base.yaw) > FRONT || Math.abs(frames[frames.length - 1]!.yaw) > FRONT) return 'not_facing';
  for (let i = 1; i < steps.length - 1; i++) {
    const f = frames[i]!, turn = f.yaw - base.yaw;
    if (steps[i] === 'left' && turn < TURN) return 'movement_missed';   // the camera picture is not mirrored: a head turning to its own left moves the nose to the picture's right
    if (steps[i] === 'right' && turn > -TURN) return 'movement_missed';
    if (steps[i] === 'closer' && f.eyes < base.eyes * NEARER) return 'movement_missed';
  }
  return null;
}
export type Verdict = { result: 'match' | 'unsure' | 'no_match' | 'retry'; code: string | null };
export function photoVerdict(steps: Step[], x: LiveFacts): Verdict {
  const f = followed(steps, x.frames); if (f) return { result: 'retry', code: f };
  if (x.toLast === null || x.toTurned === null || x.toLast < DIFFERENT_PERSON || x.toTurned < 0.3) return { result: 'retry', code: 'face_changed' };
  if (!x.profile || x.profile.faces === 0) return { result: 'retry', code: 'profile_no_face' };
  if (x.profile.faces > 1) return { result: 'retry', code: 'profile_several_faces' };
  if (x.toProfile === null) return { result: 'retry', code: 'profile_unclear' };
  if (x.toProfile < DIFFERENT_PERSON) return { result: 'no_match', code: 'not_same_person' };
  return x.toProfile >= SAME_PERSON ? { result: 'match', code: null } : { result: 'unsure', code: 'not_sure' };
}
export const likeness = (s: number | null): 'yes' | 'unsure' | 'no' | 'none' => (s === null ? 'none' : s >= SAME_PERSON ? 'yes' : s < DIFFERENT_PERSON ? 'no' : 'unsure');
