// HTTP status for every error code the API can return (introduction, auth, relationship). One table so routes cannot drift apart.
import type { ErrorCode } from '../introductions/service.ts';
import type { AuthErrorCode } from '../auth/service.ts';
import type { SocialCode } from '../social/db.ts';

export type ApiCode = ErrorCode | AuthErrorCode | SocialCode | 'UNAUTHENTICATED' | 'SIGNUP_DISABLED' | 'TERMS_REQUIRED' | 'REAUTH_REQUIRED' | 'PASSKEY_FAILED' | 'PASSKEYS_OFF' | 'CODE_REQUIRED' | 'PASSWORD_SAME' | 'UNAVAILABLE';
export const STATUS: Record<ApiCode, number> = {
  UNAUTHENTICATED: 401, INVALID_CREDENTIALS: 401, EMAIL_TAKEN: 409, OAUTH_DISABLED: 503, RATE_LIMITED: 429, INVALID_INPUT: 400, NOT_FOUND: 404, FORBIDDEN: 403, INVALID_STATE: 409, DUPLICATE_OPEN: 409,
  EXPIRED: 410, NOT_ELIGIBLE: 422, IDEMPOTENCY_CONFLICT: 422, TOO_MANY_OPEN: 429, INTERNAL: 500,
  // relationship API. A username that does not exist, is not findable, is blocked or is your own is ONE answer: 404 NOT_FOUND.
  ALREADY_CONNECTED: 409, PROFILE_PRIVATE: 403, QUOTA_EXCEEDED: 429,
  // Slice 5.3. A wrong code is 422, never 401: the web client signs out on 401.
  ACCOUNT_RESTRICTED: 403, CONTACT_NOT_VERIFIED: 403, DELIVERY_UNAVAILABLE: 503, CODE_INVALID: 422, REVIEW_UNAVAILABLE: 503, CONFLICT_OF_INTEREST: 403, ALREADY_EXISTS: 409, COOLDOWN: 429,
  USERNAME_TAKEN: 409, USERNAME_COOLDOWN: 429, IDENTITY_TAKEN: 409, DATES_DIFFER: 409, CHECK_AGAIN: 409, SAME_PICTURE: 409, INSTAGRAM_DISABLED: 503,
  SIGNUP_DISABLED: 403, TERMS_REQUIRED: 403,
  // Account security. Like a wrong code, a refused passkey or a re-entry request is never 401: the web client signs out on 401.
  REAUTH_REQUIRED: 403, PASSKEY_FAILED: 422, PASSKEYS_OFF: 404, CODE_REQUIRED: 409, PASSWORD_SAME: 422,
  // A database failure while revoking a session. Retryable: the session is still valid, the cookie is kept and the client must not sign out locally.
  UNAVAILABLE: 503,
};
