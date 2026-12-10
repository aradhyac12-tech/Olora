// The verification-provider interface. A provider says HOW an affiliation can be proven and what that proof is worth; it never holds credentials.
// Only `user_authorized_portal_evidence` is implemented. The other kinds are reserved names so that adding one is a new class, not a rewrite.
export type ProviderKind = 'user_authorized_portal_evidence' | 'oidc' | 'saml' | 'official_api' | 'signed_assertion' | 'verifiable_credential' | 'verification_url' | 'email' | 'document' | 'manual_review';
export interface ProviderConfig { id: string; institutionId: string; kind: ProviderKind; portalUrl: string | null; authIntegration: 'none' | 'oidc' | 'saml'; apiIntegration: 'none' | 'official_api';
  automatedScraping: false; credentialCollection: false; evidenceSubmission: boolean; manualReviewFallback: boolean; signedAssertionSupported: boolean; issuerVerifiable: boolean; endorsedByInstitution: boolean; instructions: { steps?: string[]; availability?: string } }
/** What a provider's output may be called. Returning from a portal is never evidence: only a signed assertion or an issuer-controlled check can raise the ceiling. */
export type IndependentMethod = 'digital_signature' | 'issuer_verification_link' | 'institution_assertion';
export interface ProviderCapability { returnFromPortalProvesLogin: false; maxLevel: 'document_reviewed' | 'institution_confirmed'; independentMethods: IndependentMethod[] }
/** What a provider's evidence can ever be worth. A document someone looked at is `document_reviewed`. It can only become `institution_confirmed` through a channel that does not depend on OLOra's own judgement:
 *  - digital_signature: the PDF carries a signature (the code checks the marker exists; a reviewer validates it with an external tool and records the result; OLOra does not validate signatures itself);
 *  - issuer_verification_link: only for a provider an operator has marked `issuerVerifiable` (the institution publishes a page that confirms its documents);
 *  - institution_assertion: only when signed assertions are really supported, which needs a verifier that is not built, so it is never offered today. */
export function capabilityOf(c: Pick<ProviderConfig, 'issuerVerifiable' | 'signedAssertionSupported'>): ProviderCapability {
  const independentMethods: IndependentMethod[] = ['digital_signature'];
  if (c.issuerVerifiable) independentMethods.push('issuer_verification_link');
  if (c.signedAssertionSupported) independentMethods.push('institution_assertion');
  return { returnFromPortalProvesLogin: false, maxLevel: independentMethods.length ? 'institution_confirmed' : 'document_reviewed', independentMethods };
}
export const PORTAL_NOTICE = 'OLOra does not collect your MyEDU password or access your private student account. You authenticate directly with your university and provide only the evidence needed to verify your affiliation.';
export const NOT_ENDORSED = 'This is a document check run by OLOra. It is not an official integration with, or endorsed by, the university.';

/** Future signed assertions. Verification itself needs the issuer's public key, so it is an injected port; with none configured every assertion is refused. */
export interface Assertion { issuer: string; audience: string; subject: string; issuedAt: number; expiresAt: number; nonce: string; signature: string }
export interface AssertionVerifier { verifySignature(a: Assertion): Promise<boolean> }
export async function checkAssertion(a: Assertion, o: { audience: string; verifier: AssertionVerifier | null; seenNonce: (n: string) => Promise<boolean>; now?: number }): Promise<'ok' | 'unsupported' | 'expired' | 'wrong_audience' | 'replayed' | 'bad_signature'> {
  if (!o.verifier) return 'unsupported';
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  if (a.expiresAt <= now || a.issuedAt > now + 60) return 'expired';
  if (a.audience !== o.audience) return 'wrong_audience';
  if (await o.seenNonce(a.nonce)) return 'replayed';
  return (await o.verifier.verifySignature(a)) ? 'ok' : 'bad_signature';
}
