// Request contracts for University Connect. Same rules as contracts/trust.ts: every body is parsed, unknown keys are rejected.
import { z } from 'zod';
import { AFFILIATION_TYPES, DEGREES, EVIDENCE_TYPES, REJECT_REASONS } from '../university/service.ts';

// eslint-disable-next-line no-control-regex
const line = (min: number, max: number) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u001f\u007f]*$/);
const uuid = z.string().uuid();
const year = z.number().int().min(1950).max(2100);
export const UniEmpty = z.object({}).strict();
export const EducationBody = z.object({ institutionId: uuid, campusId: uuid.nullish(), facultyId: uuid.nullish(), departmentId: uuid.nullish(), programmeId: uuid.nullish(), degreeType: z.enum(DEGREES).nullish(), fieldOfStudy: line(2, 120).nullish(),
  affiliationType: z.enum(AFFILIATION_TYPES), startYear: year.nullish(), expectedYear: year.nullish(), completionYear: year.nullish() }).strict()
  .refine((b) => b.startYear == null || b.completionYear == null || b.completionYear >= b.startYear, 'years out of order');
export const EducationVisibilityBody = z.object({ showInstitution: z.boolean().optional(), showFaculty: z.boolean().optional(), showProgramme: z.boolean().optional(), showStatus: z.boolean().optional(), showYears: z.boolean().optional(), showBadge: z.boolean().optional() })
  .strict().refine((b) => Object.keys(b).length > 0, 'nothing to update');
export const OccupationBody = z.object({ profession: line(2, 120).nullish(), jobTitle: line(2, 120).nullish(), industry: line(2, 120).nullish(), employer: line(2, 120).nullish(), employmentStatus: z.enum(['employed', 'self_employed', 'seeking', 'retired', 'other']),
  workLocation: line(2, 120).nullish(), qualifications: line(1, 300).nullish(), showOccupation: z.boolean().optional(), showEmployer: z.boolean().optional(), showLocation: z.boolean().optional() }).strict()
  .refine((b) => b.profession != null || b.jobTitle != null, 'profession or job title required');
export const SessionBody = z.object({ educationId: uuid, providerId: z.string().regex(/^[a-z0-9_]{3,40}$/) }).strict();
export const EvidenceBody = z.object({ sessionId: uuid, challenge: z.string().regex(/^[A-Za-z0-9_-]{12}$/), evidenceType: z.enum(EVIDENCE_TYPES), contentBase64: z.string().min(130).max(8_400_000), nameOnDocument: line(2, 120).nullish() }).strict();
export const AppealBody = z.object({ note: line(10, 600) }).strict();
export const ViewBody = z.object({ username: z.string().min(3).max(64) }).strict();
export const SearchBody = z.object({ institutionId: uuid.optional(), facultyId: uuid.optional(), departmentId: uuid.optional(), programmeId: uuid.optional(), occupation: line(2, 60).optional(), offset: z.number().int().min(0).max(500).optional() }).strict();
export const GrantBody = z.object({ grant: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export const ReviewDecisionBody = z.object({ decision: z.enum(['mark_reviewed', 'confirm_institution', 'reject', 'request_more', 'revoke']), reasonCode: z.enum(REJECT_REASONS).optional(), justification: line(10, 600).optional(), documentName: line(2, 120).optional(),
  validUntil: z.string().datetime().optional(), independentVerification: z.enum(['digital_signature', 'issuer_verification_link', 'institution_assertion']).optional(),
  issuer: line(2, 160).optional(), evidenceReference: line(3, 300).optional(), verificationSource: z.enum(['issuer_website', 'signature_validation', 'institution_statement']).optional(), signatureResult: z.enum(['not_applicable', 'valid']).optional() }).strict();
export const AppealDecisionBody = z.object({ uphold: z.boolean(), justification: line(10, 600) }).strict();
export const SuspendBody = z.object({ suspended: z.boolean() }).strict();
export const RekeyBody = z.object({ limit: z.number().int().min(1).max(200).optional(), confirm: z.literal(true) }).strict();
export const DirectoryBody = z.discriminatedUnion('op', [
  z.object({ op: z.literal('institution'), id: uuid, nameLocal: line(2, 160).nullish(), nameEn: line(2, 160).nullish(), nameRu: line(2, 160).nullish(), country: z.string().regex(/^[A-Z]{2}$/).nullish(), city: line(2, 80).nullish(), website: z.string().regex(/^https:\/\/[^\s]+$/).max(200).nullish(),
    provenance: z.enum(['unconfirmed', 'public_source', 'institution_issued']).optional(), provenanceNote: line(1, 300).nullish(), active: z.boolean().optional(), verifiedNow: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('alias'), institutionId: uuid, alias: line(2, 160), language: z.string().regex(/^[a-z]{2}$/).nullish() }).strict(),
  z.object({ op: z.literal('campus'), institutionId: uuid, name: line(2, 160), city: line(2, 80).nullish() }).strict(),
  z.object({ op: z.literal('faculty'), institutionId: uuid, name: line(2, 200), campusId: uuid.nullish() }).strict(),
  z.object({ op: z.literal('department'), facultyId: uuid, name: line(2, 200) }).strict(),
  z.object({ op: z.literal('programme'), facultyId: uuid, name: line(2, 200), departmentId: uuid.nullish(), degreeType: z.enum(DEGREES).nullish() }).strict(),
]);
export const InstQuery = z.object({ q: z.string().max(80).optional() }).strict();
export const CursorQuery = z.object({ cursor: z.string().regex(/^[0-9]{1,12}$/).optional() }).strict();
