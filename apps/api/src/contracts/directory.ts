// Request contracts for the university directory and for the universities a person lists on their profile.
import { z } from 'zod';
// eslint-disable-next-line no-control-regex
const line = (min: number, max: number) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u001f\u007f]*$/);
const year = z.number().int().min(1900).max(2100);
export const DirSearchQuery = z.object({ country: z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()), q: z.string().max(80).optional(), after: z.string().max(300).optional(), limit: z.coerce.number().int().min(1).max(50).optional() }).strict();
export const DirSubmitBody = z.object({ name: line(2, 160), country: z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()), website: z.string().trim().min(4).max(300) }).strict();
export const DirDecisionBody = z.object({ approve: z.boolean() }).strict();
export const ProfileUniBody = z.object({ institutionId: z.string().uuid(), programme: line(2, 120).nullish(), faculty: line(2, 120).nullish(), department: line(2, 120).nullish(),
  startYear: year.nullish(), endYear: year.nullish(), current: z.boolean().optional(), visible: z.boolean().optional() }).strict();
