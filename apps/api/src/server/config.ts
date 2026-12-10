// Environment -> validated config. Fails fast at startup with a message that never echoes secret values.
import { DB_SSL_MODES } from './dbConfig.ts';
import { parseAdminEmails } from '../admin/grant.ts';
import type { DbSslMode } from './dbConfig.ts';
import { parseCookieMode } from './sessionCookie.ts';
// Olora's own web and app origins are always allowed, so a missing or misspelt CORS_ORIGINS can no longer make sign-in look like "Cannot reach the server". CORS_ORIGINS adds more (exact origins only).
export const DEFAULT_ORIGINS = ['https://heyolora.com', 'https://www.heyolora.com', 'https://localhost', 'capacitor://localhost'];
export interface Config { sessionCookie: import('./sessionCookie.ts').CookieMode; passwordSignup: boolean; databaseUrl: string; databaseSsl: DbSslMode; port: number; host: string; logLevel: string; corsOrigins: string[]; trustProxy: boolean; supabase: { url: string; anonKey: string } | null;
  /** Instagram Login (verified Instagram). null = feature off. */ instagram: { appId: string; appSecret: string; redirectUri: string; configId: string | null } | null; webReturnUrl: string | null; appScheme: string; /** Google-verified addresses that become administrators. */ adminEmails: string[]; }

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const problems: string[] = [];
  const databaseUrl = env.DATABASE_URL ?? '';
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push('DATABASE_URL must start with postgres:// or postgresql://');
  const port = Number(env.API_PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('API_PORT must be an integer 1-65535');
  if ((env.CORS_ORIGINS ?? '').split(',').some((x) => x.trim() === '*')) problems.push('CORS_ORIGINS must list exact origins, not *');
  const sbUrl = (env.SUPABASE_URL ?? '').trim(), sbKey = (env.SUPABASE_ANON_KEY ?? '').trim();
  if ((sbUrl || sbKey) && (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(sbUrl) || sbKey.length < 20)) problems.push('SUPABASE_URL must be https://<ref>.supabase.co and SUPABASE_ANON_KEY must be set together');
  const webReturn = (env.PUBLIC_APP_URL ?? '').trim();
  if (webReturn && !/^https:\/\/[^\s#]+$/.test(webReturn)) problems.push('PUBLIC_APP_URL must be an https URL');
  const appScheme = (env.APP_SCHEME ?? 'olora').trim();
  if (!/^[a-z][a-z0-9+.-]{1,31}$/.test(appScheme)) problems.push('APP_SCHEME must be a URL scheme such as olora');
  const dbSsl = (env.DATABASE_SSL || 'auto').trim().toLowerCase();
  if (!(DB_SSL_MODES as readonly string[]).includes(dbSsl)) problems.push('DATABASE_SSL must be one of ' + DB_SSL_MODES.join(', '));
  // Production must verify the database's certificate. no-verify / disable / auto (URL-driven) are refused unless the operator states, in a logged override, that they accept an unauthenticated database connection.
  if (env.NODE_ENV === 'production' && dbSsl !== 'verify' && env.ALLOW_UNVERIFIED_DB_TLS !== '1') problems.push('In production DATABASE_SSL must be verify (with DATABASE_CA_CERT or NODE_EXTRA_CA_CERTS). For a deliberate, temporary exception set ALLOW_UNVERIFIED_DB_TLS=1 and plan to remove it (docs/tls-rollout.md)');
  const tp = (env.TRUST_PROXY ?? 'false').trim().toLowerCase();
  if (tp !== 'true' && tp !== 'false') problems.push('TRUST_PROXY must be true or false');
  const cookieMode = parseCookieMode(env.SESSION_COOKIE); if (cookieMode === null) problems.push('SESSION_COOKIE must be off, on or only');
  const signup = (env.PASSWORD_SIGNUP ?? '').trim().toLowerCase();
  if (signup !== '' && signup !== 'true' && signup !== 'false') problems.push('PASSWORD_SIGNUP must be true or false');
  let adminEmails: string[] = [];
  try { adminEmails = parseAdminEmails(env.ADMIN_EMAILS); } catch (e) { problems.push((e as Error).message); }
  if (problems.length) throw new Error('Invalid configuration:\n- ' + problems.join('\n- '));
  return { sessionCookie: cookieMode ?? 'off', databaseUrl, databaseSsl: dbSsl as DbSslMode, port, host: env.API_HOST ?? '127.0.0.1', logLevel: env.LOG_LEVEL ?? 'info',
    corsOrigins: [...new Set([...DEFAULT_ORIGINS, ...(env.CORS_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean)])],
    trustProxy: tp === 'true',
    supabase: sbUrl && sbKey ? { url: sbUrl, anonKey: sbKey } : null,
    instagram: null, webReturnUrl: webReturn || null, appScheme, adminEmails,
    // New email-and-password accounts. They confirm a code only when mail is configured, so production leaves this off unless asked.
    passwordSignup: signup === '' ? env.NODE_ENV !== 'production' : signup === 'true' };
}
