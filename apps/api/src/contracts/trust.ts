// Request contracts for the Slice 5.3 routes. Same rules as contracts/index.ts: every body is parsed, unknown keys are rejected.
import { MAX_IMPORT_BYTES } from '../vision/kind.ts';
import { z } from 'zod';
import { RELATIONSHIP_TYPES, SubjectSchema, normalizeUsername } from './index.ts';
import { IDENTITY_METHODS, IDENTITY_CHECKS } from '../trust/identity.ts';
import { IMPERSONATION_REASONS } from '../moderation/reports.ts';
import { MOD_ACTIONS } from '../moderation/review.ts';
import { COMMUNITY_TYPES, JOIN_METHODS } from '../growth/communities.ts';

// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/; // newlines and tabs are fine in longer text
const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(NO_CONTROL);
const line = (min: number, max: number) => text(min, max).regex(/^[^\r\n\t]*$/);
const uuid = z.string().uuid();
const username = z.string().max(64).transform((s, ctx) => { const n = normalizeUsername(s); if (n === null) ctx.addIssue({ code: 'custom', message: 'invalid username' }); return n ?? ''; });
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const Empty = z.object({}).strict();
export const CodeBody = z.object({ code: z.string().trim().regex(/^[0-9]{6}$/) }).strict();
export const TrustPrivacyBody = z.object({ findableByName: z.boolean().optional(), showContactVerified: z.boolean().optional(), showIdentityCheck: z.boolean().optional(),
  showMutualConnections: z.boolean().optional(), showAccountAge: z.boolean().optional(), allowOffnetRequests: z.boolean().optional() })
  .strict().refine((b) => Object.keys(b).length > 0, 'nothing to update');

export const IdentityDecisionBody = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), method: z.enum(IDENTITY_METHODS), checks: z.array(z.enum(IDENTITY_CHECKS)).length(IDENTITY_CHECKS.length), expectedName: line(1, 100), dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), evidenceReference: line(1, 120).optional() }).strict(),
  z.object({ decision: z.enum(['reject', 'need_info', 'revoke']), reasonCode: z.string().regex(/^[a-z_]{3,40}$/) }).strict(),
]);

export const VisibilityBody = z.object({ visible: z.boolean() }).strict();

const httpsUrl = z.string().trim().max(500).regex(/^https:\/\/[^\s]+$/);
export const ImpersonationBody = z.object({ subject: z.union([z.object({ username }).strict(), SubjectSchema]), reason: z.enum(IMPERSONATION_REASONS),
  details: text(1, 1000).optional(), evidenceUrl: httpsUrl.optional(), alsoBlock: z.boolean().optional() }).strict();
export const ReplyBody = z.object({ text: text(1, 1000) }).strict();
export const QueueQuery = z.object({ status: z.enum(['open', 'closed']).default('open') }).strict();
export const NoteBody = z.object({ note: text(1, 1000) }).strict();
export const ActionBody = z.object({ action: z.enum(MOD_ACTIONS), reason: text(3, 500), targetId: uuid.optional(), days: z.number().int().min(1).max(90).optional() }).strict();
export const LiftBody = z.object({ reason: text(3, 500) }).strict();
export const DismissPersonBody = z.object({ username: z.string().min(1).max(40) }).strict();
export const WebPushBody = z.object({ endpoint: z.string().url().max(1024), p256dh: z.string().min(80).max(100), auth: z.string().min(20).max(30) }).strict();
export const WebPushRemoveBody = z.object({ endpoint: z.string().url().max(1024) }).strict();
export const PushTokenBody = z.object({ token: z.string().min(20).max(4096) }).strict();
export const PasswordAddBody = z.object({ code: z.string().regex(/^[0-9]{6}$/), password: z.string().min(10).max(128) }).strict();
export const PhoneBody = z.object({ phone: line(1, 32).nullable() }).strict();
export const MemberRoleBody = z.object({ role: z.enum(['admin', 'identity_reviewer']), on: z.boolean() }).strict();
export const MemberSearchBody = z.object({ query: line(0, 120).optional(), blockedOnly: z.boolean().optional(), staffOnly: z.boolean().optional(), offset: z.number().int().min(0).max(100000).optional() }).strict();
export const BlockMemberBody = z.object({ reason: text(3, 500), days: z.number().int().min(1).max(90).optional() }).strict();
export const AppealBody = z.union([
  z.object({ actionId: uuid, reason: text(10, 1000) }).strict(),
  z.object({ subject: z.literal('identity_check'), reason: text(10, 1000) }).strict(),
]);
export const AppealDecisionBody = z.object({ decision: z.enum(['upheld', 'denied']), note: text(3, 500) }).strict();

export const UsernameOnlyBody = z.object({ username }).strict();
export const DirectoryBody = z.object({ after: z.string().max(400).optional(), q: z.string().trim().max(80).optional() }).strict();
export const NameSearchBody = z.object({ query: z.string().trim().max(80).regex(/^[^\u0000-\u001f\u007f]*$/), communityId: uuid.optional(), universityId: uuid.optional() }).strict()
  .refine((b) => b.universityId !== undefined || b.query.length >= 1, 'query or universityId required');

export const FindingBody = z.object({ byContacts: z.boolean().optional(), byPhone: z.boolean().optional(), nearby: z.boolean().optional() }).strict();
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
export const ContactHashesBody = z.object({ hashes: z.array(hex64).max(100), phones: z.array(hex64).max(100).optional() }).strict().refine((b) => b.hashes.length + (b.phones?.length ?? 0) <= 100) // 100 values is about 7 KB: the API body limit is 8 KB;
export const HereBody = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).strict();

const tag = z.string().trim().min(1).max(40).regex(/^[^\r\n\t]*$/);
export const DiscoveryProfileBody = z.object({ skills: z.array(tag).max(10).optional(), interests: z.array(tag).max(10).optional(), canHelp: z.string().max(300).nullable().optional(), wantsToMeet: z.string().max(300).nullable().optional(),
  industry: z.string().max(80).nullable().optional(), education: z.string().max(200).nullable().optional(), experience: z.string().max(300).nullable().optional(), showBackground: z.boolean().optional(),
  showSkills: z.boolean().optional(), showInterests: z.boolean().optional(), showCanHelp: z.boolean().optional(), showWants: z.boolean().optional() }).strict();
export const REASON_KINDS = ['interest', 'skill', 'help', 'headline', 'background', 'path', 'community', 'university'] as const;
export const FeedbackBody = z.object({ username: line(1, 40), kind: z.enum(['relevant', 'not_relevant', 'know_them', 'not_interested', 'hide', 'fewer']), reasonKind: z.enum(REASON_KINDS).optional() }).strict()
  .refine((b) => (b.kind === 'fewer') === (b.reasonKind !== undefined), 'reasonKind goes with fewer, and only with it');
export const PeopleQueryBody = z.object({ need: z.enum(['career', 'education', 'business', 'projects', 'expertise', 'mentorship', 'collaboration', 'skills', 'networking']).optional(), q: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(24).optional(), exclude: z.array(z.string().trim().toLowerCase().max(30)).max(80).optional() }).strict();

export const InviteCreateBody = z.object({ maxUses: z.number().int().min(1).max(10).optional(), expiresInDays: z.number().int().min(1).max(30).optional() }).strict();
export const TokenBody = z.object({ token }).strict();
export const RedeemBody = z.object({ token, decision: z.enum(['accept', 'decline']), relationshipType: z.enum(RELATIONSHIP_TYPES).optional(), knowsInviter: z.boolean().optional(), makeDiscoverable: z.boolean().optional() }).strict();
export const OffnetBody = z.object({ connectionId: uuid, targetName: line(2, 80), targetContext: line(1, 160).optional(), message: text(1, 1000) }).strict();
export const RespondBody = z.object({ decision: z.enum(['accept', 'decline']) }).strict();

export const CommunitiesQuery = z.object({ q: z.string().max(80).optional(), type: z.enum(COMMUNITY_TYPES).optional(), mine: z.enum(['true', 'false']).optional() }).strict();
export const CommunityBody = z.object({ name: line(2, 100), type: z.enum(COMMUNITY_TYPES), location: line(1, 80).optional(), description: text(10, 500), membershipRules: text(1, 500).optional(),
  joinMethod: z.enum(JOIN_METHODS), memberCountVisible: z.boolean().optional() }).strict();
export const JoinBody = z.object({ code: token.optional(), showMembership: z.boolean().optional() }).strict();
export const ShowBody = z.object({ show: z.boolean() }).strict();
export const MemberDecisionBody = z.object({ memberRef: z.string().regex(/^[0-9a-f]{64}$/), decision: z.enum(['approve', 'reject', 'remove', 'make_admin']) }).strict();
export const CommunityUpdateBody = z.object({ description: text(10, 500).optional(), membershipRules: text(1, 500).optional(), memberCountVisible: z.boolean().optional(), rotateCode: z.boolean().optional() })
  .strict().refine((b) => Object.keys(b).length > 0, 'nothing to update');
export const CommunityDecisionBody = z.object({ status: z.enum(['approved', 'rejected', 'suspended']), verified: z.boolean() }).strict();

export const OutcomeBody = z.object({ outcome: z.enum(['connected', 'wrong_person', 'no_contact']) }).strict();
export const DismissBody = z.object({ dismissed: z.boolean() }).strict();

export const ReleaseTicketBody = z.object({ build: z.number().int().min(1).max(2_000_000_000) }).strict();
export const ReleasePublishBody = z.object({ build: z.number().int().min(1).max(2_000_000_000), version: z.string().regex(/^[0-9]+(\.[0-9]+){0,3}([-+][0-9A-Za-z.-]{1,20})?$/).max(30), notes: z.string().max(400) }).strict();

// ---- OLOra Tap
export const TapStartBody = z.object({ via: z.enum(['qr', 'nfc']).default('qr') }).strict();
export const TapRedeemBody = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).strict();

// ---- Identity verification (legal name, date of birth, 18+)
export const IdvSubmitBody = z.object({
  method: z.enum(['passport', 'aadhaar', 'pan']), given: z.string().min(1).max(80), middle: z.string().max(80).nullish(), family: z.string().min(1).max(80),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), consent: z.literal(true), consentVersion: z.literal('v1'),
  issuingCountry: z.string().regex(/^[A-Z]{2}$/).optional(), credentialNumber: z.string().min(4).max(24).optional(), expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  mrz: z.tuple([z.string().length(44), z.string().length(44)]).optional(),
}).strict();
export const IdvCallbackBody = z.object({}).passthrough();

// Photo, age and document checks (trust/checks/service.ts)
const b64 = (max: number) => z.string().min(1000).max(Math.ceil(max / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/);
const yes = z.literal(true); // consent is given in the request itself, never assumed
export const LiveStartBody = z.object({ purpose: z.enum(['photo', 'document']), consent: yes }).strict();
export const LiveFrameBody = z.object({ n: z.number().int().min(1).max(6), image: b64(260 * 1024), virtualCamera: z.boolean().optional() }).strict();
// Where a picture came from: sealed by the server when it saw the picture, opened by the server when it is sent. `fromFile` and `edited` are still accepted from older apps and count for nothing.
const proof = z.string().min(40).max(1200).regex(/^[A-Za-z0-9_-]+$/), side = z.enum(['front', 'back']), share = z.number().min(0).max(1);
export const PictureImportBody = z.object({ side, file: z.string().min(100).max(Math.ceil(MAX_IMPORT_BYTES / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/), turns: z.number().int().min(0).max(3).optional(), cut: z.object({ x: share, y: share, w: z.number().min(0.05).max(1), h: z.number().min(0.05).max(1) }).strict().optional(), consent: yes }).strict();
export const CameraOpenBody = z.object({ side }).strict();
export const CameraTakenBody = z.object({ side, ticket: proof, sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const DocumentBody = z.object({ docType: z.enum(['passport', 'national_id', 'driving_licence', 'residence_permit', 'travel_document']), country: z.string().regex(/^[A-Z]{2}$/), front: b64(1_400_000), back: b64(1_400_000).optional(), frontProof: proof.optional(), backProof: proof.optional(), legalName: line(1, 120).optional(), appeal: text(10, 500).optional(), fromFile: z.boolean().optional(), edited: z.boolean().optional(), tilts: z.array(b64(260 * 1024)).max(3).optional(), consent: yes }).strict();
const small = (max: number) => z.string().min(4).max(Math.ceil(max / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const ChipBody = z.object({ sod: small(24_000), dg1: small(400), dg2: small(180_000), dg14: small(8_000).optional(), dg15: small(4_000).optional(), answer: small(1_024).optional() }).strict();
export const TrustListBody = z.object({ file: b64(5_000_000) }).strict();
export const PhotoReviewBody = z.object({ consent: yes, note: text(1, 300).optional() }).strict();
export const ShownBody = z.object({ dimension: z.enum(['live', 'photo', 'age']), shown: z.boolean() }).strict();
export const DimensionBody = z.object({ dimension: z.enum(['live', 'photo', 'age']) }).strict();
export const CaseDecisionBody = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), documentNumber: line(1, 40).optional(), expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), noExpiry: z.boolean().optional(), dateChecked: z.boolean().optional(), confirmed: z.array(z.enum(['live_person_seen', 'selfie_matches_profile', 'document_photo_reviewed', 'selfie_matches_document', 'name_matches_profile'])).min(1).max(4), identity: z.boolean().optional(), expectedName: line(1, 100).optional() }).strict(),
  z.object({ decision: z.enum(['reject', 'again']), reasonCode: z.string().regex(/^[a-z0-9_]{3,40}$/) }).strict(),
]);
export const CheckRevokeBody = z.object({ dimension: z.enum(['live', 'photo', 'age']), reasonCode: z.enum(['new_evidence', 'issued_in_error', 'impersonation_confirmed']) }).strict();
export const SignalSeenBody = z.object({ id: z.number().int().positive() }).strict();
export const GenderBody = z.object({ value: z.enum(['man', 'woman', 'self_described', 'not_said']).nullable(), selfText: line(1, 40).optional(), shown: z.boolean() }).strict();
// Stars for the app, bug reports (admin/feedback.ts)
export const RatingBody = z.object({ stars: z.number().int().min(1).max(5), text: z.string().max(1000).optional(), device: z.string().max(160).optional() }).strict();
export const BugBody = z.object({ text: z.string().min(5).max(1000), place: z.string().max(40).optional(), device: z.string().max(160).optional() }).strict();
// What the app reports by itself when something fails (admin/problems.ts, web/health.js)
const Problem = z.object({ kind: z.enum(['crash', 'freeze', 'error', 'blank', 'load', 'server', 'check']), name: z.string().min(1).max(120), message: z.string().max(600), stack: z.string().max(6000).optional(), place: z.string().max(60).optional(), trail: z.array(z.string().max(120)).max(25).optional(),
  at: z.string().max(40).optional(), times: z.number().int().min(1).max(1000).optional(), phone: z.record(z.string().max(24), z.union([z.string().max(200), z.number(), z.boolean()])).refine((o) => Object.keys(o).length <= 24).optional() }).strict();
export type ProblemReport = z.infer<typeof Problem>;
export const ProblemsBody = z.object({ reports: z.array(Problem).min(1).max(5) }).strict();
// One picture of a document again, without starting over
export const DocumentAgainBody = z.object({ front: b64(1_400_000).optional(), back: b64(1_400_000).optional(), frontProof: proof.optional(), backProof: proof.optional(), tilts: z.array(b64(260 * 1024)).max(3).optional(), fromFile: z.boolean().optional(), edited: z.boolean().optional() }).strict().refine((x) => !!x.front || !!x.back);
