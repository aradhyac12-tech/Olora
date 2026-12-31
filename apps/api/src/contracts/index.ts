// Typed request (Zod) and response (TypeScript) contracts for the relationship API. Every body/query/param is parsed here;
// nothing downstream sees unvalidated input. Unknown keys are rejected (.strict()).
import { z } from 'zod';

export const RELATIONSHIP_TYPES = ['acquaintance', 'colleague', 'classmate', 'family', 'community_member'] as const;
export type RelationshipTypeName = (typeof RELATIONSHIP_TYPES)[number];
/** Self-declared platforms are profile notes only; they are never verification evidence. */
export const PLATFORMS = ['linkedin', 'x', 'github', 'website', 'other'] as const;

// ---------------------------------------------------------------- usernames
export const USERNAME_MIN = 3, USERNAME_MAX = 30;
export const USERNAME_RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'support', 'help', 'olora', 'official', 'staff', 'moderator', 'mod', 'security',
  'api', 'www', 'app', 'null', 'undefined', 'me', 'you', 'user', 'users', 'anonymous', 'team', 'info', 'contact', 'abuse', 'privacy', 'terms', 'login', 'logout', 'register', 'settings']);
const USERNAME_RE = /^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$/;
/** Lowercases + trims. Returns the canonical username, or null when it is not a legal username. */
export function normalizeUsername(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const u = v.trim().replace(/^@/, '').toLowerCase();
  if (u.length < USERNAME_MIN || u.length > USERNAME_MAX || !USERNAME_RE.test(u) || /[._]{2}/.test(u) || USERNAME_RESERVED.has(u)) return null;
  return u;
}
/** Why a candidate is not acceptable, for the UI (no DB access). */
export function usernameProblem(v: unknown): 'too_short' | 'too_long' | 'characters' | 'edges' | 'repeated' | 'reserved' | null {
  if (typeof v !== 'string') return 'characters';
  const u = v.trim().replace(/^@/, '').toLowerCase();
  if (u.length < USERNAME_MIN) return 'too_short';
  if (u.length > USERNAME_MAX) return 'too_long';
  if (!/^[a-z0-9._]+$/.test(u)) return 'characters';
  if (!/^[a-z0-9].*[a-z0-9]$/.test(u)) return 'edges';
  if (/[._]{2}/.test(u)) return 'repeated';
  if (USERNAME_RESERVED.has(u)) return 'reserved';
  return null;
}
const username = z.string().max(64).transform((s, ctx) => { const n = normalizeUsername(s); if (n === null) ctx.addIssue({ code: 'custom', message: 'invalid username' }); return n ?? ''; });
export const UsernameBody = z.object({ username }).strict();
export const UsernameParams = z.object({ username }).strict();
export const UsernameCheckQuery = z.object({ username: z.string().max(64) }).strict();
export const REPORT_REASONS = ['spam', 'harassment', 'impersonation', 'unsafe', 'other'] as const;

// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(NO_CONTROL);
export const uuidSchema = z.string().uuid();


export const ConnectionRequestBody = z.object({ username, relationshipType: z.enum(RELATIONSHIP_TYPES), note: text(1, 200).optional() }).strict();
export type ConnectionRequestInput = z.infer<typeof ConnectionRequestBody>;

/** Both boxes must be ticked: the version shown, and a self-declared "18 or older". */
export const PolicyAcceptBody = z.object({ version: z.string().max(10), adult: z.literal(true), terms: z.literal(true) }).strict();
export const NotificationsReadBody = z.object({ upTo: z.string().regex(/^[0-9]{1,18}$/) }).strict();
export const IdParams = z.object({ id: uuidSchema }).strict();
export const ConnectionsQuery = z.object({ status: z.enum(['confirmed', 'pending', 'ended', 'all']).default('all') }).strict();
export const PermissionBody = z.object({ allowIntroductions: z.boolean() }).strict();

export const ProfilePatchBody = z.object({
  displayName: text(1, 100).optional(),
  /** Self-declared, shown to people who can find you, to help them tell you apart from others with a similar name. */
  headline: z.union([text(1, 120), z.null()]).optional(), location: z.union([text(1, 80), z.null()]).optional(), distinguishingNote: z.union([text(1, 200), z.null()]).optional(),
}).strict().refine((b) => Object.values(b).some((v) => v !== undefined), 'nothing to update');
export type ProfilePatch = z.infer<typeof ProfilePatchBody>;

/** A re-encoded JPEG as base64 (the API checks the bytes). There is deliberately no way to set a picture by link. */
export const PhotoBody = z.object({ image: z.string().min(100).max(140_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict();

export const PrivacyBody = z.object({ discoverable: z.boolean().optional(), acceptsIntroductions: z.boolean().optional(), showTrustCount: z.boolean().optional() })
  .strict().refine((b) => b.discoverable !== undefined || b.acceptsIntroductions !== undefined || b.showTrustCount !== undefined, 'nothing to update');
export type PrivacyInput = z.infer<typeof PrivacyBody>;

export const IdentityBody = z.object({ platform: z.enum(PLATFORMS), username: text(1, 100).transform((s) => s.replace(/^@/, '')) }).strict()
  .refine((b) => b.username.length >= 1 && /^[A-Za-z0-9._\-/:]+$/.test(b.username), 'invalid handle');
export type IdentityInput = z.infer<typeof IdentityBody>;
export const InstagramStartBody = z.object({ client: z.enum(['web', 'app']).default('web') }).strict(); // legacy route contract; feature is disabled
export const IdentityVisibilityBody = z.object({ isPublic: z.boolean() }).strict();

/** Who a block/report refers to. NEVER a raw user id: only things the caller legitimately holds. */
export const SubjectSchema = z.union([
  z.object({ connectionId: uuidSchema }).strict(),
  z.object({ introductionId: uuidSchema, party: z.enum(['requester', 'connector', 'target']) }).strict(),
  z.object({ conversationId: uuidSchema }).strict(),
]);
export type Subject = z.infer<typeof SubjectSchema>;
export const BlockBody = z.object({ subject: SubjectSchema }).strict();
export const ReportBody = z.object({
  subject: SubjectSchema, reason: z.enum(REPORT_REASONS), details: text(1, 1000).optional(), alsoBlock: z.boolean().optional(),
  /** One message of a conversation: it is copied to the report so a reviewer can read that message, and nothing else. */
  messageId: z.string().regex(/^[1-9][0-9]{0,17}$/).optional(),
}).strict().refine((b) => b.messageId === undefined || 'conversationId' in b.subject, { message: 'messageId needs a conversation', path: ['messageId'] });
export type ReportInput = z.infer<typeof ReportBody>;

export const DeleteAccountBody = z.object({ confirm: z.literal('delete my account'), password: z.string().min(1).max(128).optional() }).strict();
export const ByUsernameSearchBody = z.object({ username }).strict();
export const QuietHours = z.object({ start: z.number().int().min(0).max(1439), end: z.number().int().min(0).max(1439), offset: z.number().int().min(-840).max(840) }).strict();
export const NotificationPrefsBody = z.object({ progressUpdates: z.boolean().optional(), quietHours: QuietHours.nullable().optional(), emailUpdates: z.boolean().optional() }).strict().refine((v) => v.progressUpdates !== undefined || v.quietHours !== undefined || v.emailUpdates !== undefined, 'nothing to change');
export const IntroCreateBody = z.object({
  connectorId: uuidSchema, message: text(1, 1000), purpose: z.enum(['meet', 'career', 'mentorship', 'business', 'education', 'collaboration', 'advice', 'other']).optional(),
  targetId: uuidSchema.optional(), targetUsername: username.optional(),
}).strict().refine((b) => (b.targetId === undefined) !== (b.targetUsername === undefined), 'exactly one of targetId / targetUsername');

export const idemKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);

// ---------------------------------------------------------------- conversations and activity proposals
export const MESSAGE_MAX = 2000;
// eslint-disable-next-line no-control-regex
const LINES = /^[^\u0000-\u0008\u000b-\u001f\u007f]*$/; // line breaks and tabs are part of a message
const messageId = z.string().regex(/^[0-9]{1,18}$/);
export const ACTIVITIES = ['coffee', 'study', 'walk', 'call', 'discussion', 'custom'] as const;
export type ActivityName = (typeof ACTIVITIES)[number];
export const isTimeZone = (tz: string): boolean => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const timeZone = z.string().min(1).max(64).refine(isTimeZone, 'unknown time zone');
const instant = z.string().datetime({ offset: true });
export const OpenConversationBody = z.union([z.object({ connectionId: uuidSchema }).strict(), z.object({ introductionId: uuidSchema }).strict()]);
export type OpenConversationInput = z.infer<typeof OpenConversationBody>;
export const ConversationQuery = z.object({ before: messageId.optional(), after: messageId.optional() }).strict();
export const SendMessageBody = z.object({ clientId: uuidSchema, body: z.string().transform((s) => s.replace(/\r\n?/g, '\n').trim()).pipe(z.string().min(1).max(MESSAGE_MAX).regex(LINES)) }).strict();
export const ReadUpToBody = z.object({ upTo: messageId }).strict();
export const MuteBody = z.object({ muted: z.boolean() }).strict();
export const ProposalBody = z.object({
  clientId: uuidSchema, activity: z.enum(ACTIVITIES), customLabel: text(1, 60).optional(), startsAt: instant, timeZone, venue: text(1, 120).optional(), note: text(1, 300).optional(),
}).strict().refine((b) => (b.activity === 'custom') === (b.customLabel !== undefined), { message: 'a custom activity needs a name', path: ['customLabel'] });
export type ProposalInput = z.infer<typeof ProposalBody>;
export const ProposalRespondBody = z.object({
  action: z.enum(['accept', 'decline', 'counter', 'cancel']), revision: z.number().int().min(1).max(10_000), startsAt: instant.optional(), timeZone: timeZone.optional(), venue: text(1, 120).optional(),
}).strict().refine((b) => (b.action === 'counter') === (b.startsAt !== undefined && b.timeZone !== undefined), { message: 'another time needs a time', path: ['startsAt'] });
export type ProposalAnswer = z.infer<typeof ProposalRespondBody>;
export const MetBody = z.object({ met: z.boolean() }).strict();

// ---------------------------------------------------------------- response contracts
export interface PersonView {
  displayName: string; avatarUrl: string | null; username: string | null;
  /** Relationship signal (not identity proof, never a count): shown only when the owner opted in. */ communityConfirmed?: boolean | null; /** legacy response field, no longer populated */ instagram?: string | null;
}
export type ConnectionStatus = 'confirmed' | 'pending' | 'ended';
export interface ConnectionView {
  id: string; status: ConnectionStatus; /** pending only: who must act next */ awaiting: 'you' | 'them' | null;
  relationshipType: RelationshipTypeName; other: PersonView; note: string | null;
  createdAt: string; confirmedAt: string | null; expiresAt: string | null; endedAt: string | null; endedByMe: boolean;
  /** pending only: deadline for the second confirmation */ confirmBy: string | null;
  yourPermission: 'granted' | 'withheld'; /** true only when this relationship currently counts for trusted paths */ introductionsActive: boolean;
}
export interface ProfileView {
  displayName: string; email: string; avatarUrl: string | null; discoverable: boolean; /** one-time notice that discovery is on by default and this profile is private */ discoveryNotice: boolean; acceptsIntroductions: boolean; showTrustCount: boolean;
  signIn: { password: boolean; google: boolean };
  headline: string | null; location: string | null; distinguishingNote: string | null;
  username: string | null; /** ISO time after which the username may be changed again; null = now */ usernameChangeableAt: string | null;
  identities: Array<{ id: string; platform: string; username: string; verification: 'unverified' | 'pending' | 'verified'; verifiedAt: string | null; isPublic: boolean }>;
}
/** Result of looking someone up by username: what the viewer may see, plus the viewer's own relationship with them. */
export interface UserLookup { user: PersonView; existing: 'none' | 'confirmed' | 'pending' }
export interface BlockView { id: string; displayName: string; avatarUrl: string | null; createdAt: string }
