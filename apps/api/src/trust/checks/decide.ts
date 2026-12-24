// What the pictures mean. Pure rules over measurements, so every limit is in one place and can be tested. Measured evidence for the limits: docs/TRUST_CHECKS.md.
import { randomInt } from 'node:crypto';
export type Step = 'straight' | 'left' | 'right' | 'closer';
export const SAME_PERSON = 0.5;      // approve: all 223 different-person pairs scored below 0.40 and all 30 same-person pairs above this
export const DIFFERENT_PERSON = 0.38; // below this the faces do not match; between the two nobody decides automatically
export const TURN = 0.12, NEARER = 1.25, MIN_EYES = 42, FRONT = 0.16;

/** Always starts and ends facing the camera; three movements between, never the same twice in a row. Twelve orders are possible, and each movement is revealed only after the one before was answered. */
export function newSteps(pick: (n: number) => number = randomInt): Step[] {
  const all: Step[] = ['left', 'right', 'closer'], mid: Step[] = [];
  while (mid.length < 3) { const s = all[pick(3)]!; if (s !== mid[mid.length - 1]) mid.push(s); }
  return ['straight', ...mid, 'straight'];
}
export interface FrameFacts { faces: number; yaw: number; eyes: number; light: number; contrast: number; sharp: number; /** Dark glasses or a mask. Clear glasses are never "covered". */ covered: 'eyes' | 'mouth' | null; /** Strong reflections over the eyes. */ glare: boolean; /** Eye distance in the picture's own pixels. */ detail: number; /** The face runs out of the picture. */ cut: boolean }
export interface LiveFacts { frames: FrameFacts[]; profile: FrameFacts | null; /** likeness of: first live picture and profile photo; first live picture and one turned picture; first and last live picture */ toProfile: number | null; toTurned: number | null; toLast: number | null }
/** One picture good enough to compare? A code the screen explains, or null. */
export function unusable(f: FrameFacts): string | null {
  if (f.faces === 0) return 'no_face'; if (f.faces > 1) return 'several_faces';
  if (f.eyes < MIN_EYES) return 'too_far'; if (f.light < 45) return 'too_dark'; if (f.light > 232 || f.contrast < 12) return 'bad_light'; if (f.sharp < 2) return 'blurred';
  return null;
}
/** Can this profile photo be compared at all? If not, that is said, and the member may keep the photo. It says nothing about the person. */
export function unsuitable(f: FrameFacts | null): string | null {
  if (!f || f.faces === 0) return 'profile_no_face'; if (f.faces > 1) return 'profile_several_faces'; if (f.covered) return 'profile_covered'; if (f.cut) return 'profile_cut'; if (Math.abs(f.yaw) > 0.3) return 'profile_side';
  if (f.detail < 22) return 'profile_small'; if (f.light < 35 || f.contrast < 10) return 'profile_dark'; if (f.sharp < 2.2) return 'profile_smooth'; return null; // too little detail left: blurred, or smoothed by a strong filter
}
/** Did a live person follow the movements? The turn is measured by the nose leaving the middle between the eyes, which a tilted photograph does not do. */
export function followed(steps: Step[], frames: FrameFacts[]): string | null {
  if (frames.length !== steps.length) return 'incomplete';
  for (const [i, f] of frames.entries()) { const u = unusable(f); if (u) return u !== 'no_face' ? u : f.light < 12 ? 'picture_black' : steps[i] === 'closer' ? 'too_close' : steps[i] === 'straight' ? u : 'turned_too_far'; } // the reason names the movement in which the face was lost
  const base = frames[0]!, end = frames[frames.length - 1]!; if (base.covered || end.covered) return base.covered === 'eyes' || end.covered === 'eyes' ? 'eyes_covered' : 'mouth_covered';
  if (Math.abs(base.yaw) > FRONT || Math.abs(frames[frames.length - 1]!.yaw) > FRONT) return 'not_facing';
  for (let i = 1; i < steps.length - 1; i++) {
    const f = frames[i]!, turn = f.yaw - base.yaw;
    if (steps[i] === 'left' && turn < TURN) return 'movement_missed';   // the camera picture is not mirrored: a head turning to its own left moves the nose to the picture's right
    if (steps[i] === 'right' && turn > -TURN) return 'movement_missed';
    if (steps[i] === 'closer' && f.eyes < base.eyes * NEARER) return 'movement_missed';
  }
  return null;
}
/** Two separate answers. `live`: a person followed the movements and stayed the same person. `photo`: that person is on the profile photo. The second needs the first; the first never needs a photo. */
export interface Verdict { live: string | null; photo: 'match' | 'unsure' | 'no_match' | 'unsuitable' | 'none'; code: string | null }
export function samePersonThroughout(x: LiveFacts): boolean { return x.toLast !== null && x.toTurned !== null && x.toLast >= DIFFERENT_PERSON && x.toTurned >= 0.3; }
export function verdict(steps: Step[], x: LiveFacts, hasPhoto: boolean): Verdict {
  const live = followed(steps, x.frames) ?? (samePersonThroughout(x) ? null : 'face_changed'); if (live) return { live: live === 'movement_missed' && x.frames.some((f) => f.glare) ? 'glasses_glare' : live, photo: 'none', code: null };
  if (!hasPhoto) return { live: null, photo: 'none', code: 'no_photo' };
  const bad = unsuitable(x.profile) ?? (x.toProfile === null ? 'profile_unclear' : null); if (bad) return { live: null, photo: 'unsuitable', code: bad };
  if (x.toProfile! >= SAME_PERSON) return { live: null, photo: 'match', code: null };
  if (x.frames[0]!.glare || x.profile!.glare) return { live: null, photo: 'unsure', code: 'glasses_glare' }; // reflections may be the only reason
  return x.toProfile! < DIFFERENT_PERSON ? { live: null, photo: 'no_match', code: 'not_same_person' } : { live: null, photo: 'unsure', code: 'not_sure' };
}
export const likeness = (s: number | null): 'yes' | 'unsure' | 'no' | 'none' => (s === null ? 'none' : s >= SAME_PERSON ? 'yes' : s < DIFFERENT_PERSON ? 'no' : 'unsure');
