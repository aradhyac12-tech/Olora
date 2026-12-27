// Environment -> Slice 5.3 settings. Kept apart from server/config.ts; same rule: fail fast, never echo secret values.
import { consoleMailer, noMailer, resendMailer, type Mailer } from './mailer.ts';
import { fcmFromEnv, OFF, type PushSender } from '../push/fcm.ts';
import { webPushFromEnv, WEB_OFF, type WebPushSender } from '../push/webpush.ts';
import { parseMatchKeys, type MatchKeys } from '../discovery/matchTokens.ts';
import { noTelegram, type TelegramApi } from './telegram.ts';
import { parseKey, parseKeyring } from './sealed.ts';
import { LocalVision, noVision } from '../vision/client.ts';
import { idvConfigFrom, IDV_NONE, type IdvConfig } from './idv/config.ts';
import { consoleTexter, noTexter, webhookTexter, whatsappTexter, type Texter } from './texter.ts';

export interface TrustConfig { /** AUTO_VERIFY: may software confirm a document when nothing is in doubt? */ autoVerify?: import('./checks/decide.ts').AutoMode; /** Looks at pictures for the photo and document checks. Absent = those checks are not offered. */ vision?: import('../vision/client.ts').Vision; /** RESEND_WEBHOOK_SECRET (whsec_…): turns on bounce and complaint reports. */ mailWebhookSecret?: string | null; /** https origin used in email links (APP_BASE_URL). */ appBaseUrl?: string; /** Test seam for the provider's HTTP calls; production leaves it unset (global fetch). */ idvHttp?: import('./idv/didit.ts').Http; /** Identity verification providers and the duplicate-detection key (idv/config.ts). */ idv?: IdvConfig; /** 32-byte key that encrypts university evidence at rest. Absent = evidence upload is off (everything else in University Connect still works). */ evidenceKey?: Buffer | null; /** Versioned evidence keys (EVIDENCE_ENCRYPTION_KEYS); the highest version seals new evidence. */ evidenceKeyring?: import('./sealed.ts').Keyring | null; /** Secret keys for contact-matching tokens. Absent in production = matching by contacts is off. */ contactKeys?: MatchKeys | null; /** Phone push (FCM). Absent or unusable = no push. */ pusher?: PushSender; /** Browser push (VAPID). Absent or unusable = no browser push. */ webPusher?: WebPushSender; /** Where administrators upload Android app files. Absent = uploading is off. */ apkStorage?: import('../admin/appRelease.ts').ApkStorage | null; mailer: Mailer; texter: Texter; telegram: TelegramApi; identityManualReview: boolean; requireVerifiedContact: boolean; /** After sign-in: confirm email and number, add a password (each only when deliverable). */ requireAccountSetup: boolean }

export function loadTrustConfig(env: Record<string, string | undefined> = process.env): TrustConfig {
  const problems: string[] = [];
  const bool = (name: string, fallback: boolean): boolean => {
    const v = (env[name] ?? '').trim().toLowerCase();
    if (v === '') return fallback;
    if (v !== 'true' && v !== 'false') problems.push(`${name} must be true or false`);
    return v === 'true';
  };
  // MAIL_PROVIDER unset but a Resend key present means Resend: that is what the key is for.
  const provider = (env.MAIL_PROVIDER ?? '').trim().toLowerCase() || ((env.RESEND_API_KEY ?? '').trim() ? 'resend' : 'none');
  let mailer: Mailer = noMailer;
  if (provider === 'resend') {
    const apiKey = (env.RESEND_API_KEY ?? '').trim(), from = (env.EMAIL_FROM ?? env.MAIL_FROM ?? '').trim(); // EMAIL_FROM is the documented name; MAIL_FROM keeps working
    if (apiKey.length < 10 || !/^(?:[^<>\r\n]{1,80} )?<?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/.test(from)) problems.push('MAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM (for example: Olora <hello@heyolora.com>)');
    else mailer = resendMailer({ apiKey, from, base: /^https:\/\/[^\s/]+$/.test((env.APP_BASE_URL ?? '').trim().replace(/\/+$/, '')) ? env.APP_BASE_URL!.trim().replace(/\/+$/, '') : undefined });
  } else if (provider === 'console') {
    if ((env.NODE_ENV ?? '') === 'production') problems.push('MAIL_PROVIDER=console is for local development and is refused when NODE_ENV=production');
    else mailer = consoleMailer();
  } else if (provider !== 'none') problems.push('MAIL_PROVIDER must be none, resend or console');
  // Email buttons point here. Unset keeps working (the production address); a wrong value is refused rather than mailed to people.
  const rawBase = (env.APP_BASE_URL ?? '').trim().replace(/\/+$/, ''), appBaseUrl = rawBase || 'https://heyolora.com';
  if (rawBase && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(rawBase)) problems.push('APP_BASE_URL must be an https origin such as https://heyolora.com (no path)');
  const textProvider = (env.TEXT_PROVIDER ?? '').trim().toLowerCase() || 'none';
  let texter: Texter = noTexter;
  if (textProvider === 'whatsapp') {
    const token = (env.WHATSAPP_TOKEN ?? '').trim(), phoneId = (env.WHATSAPP_PHONE_ID ?? '').trim(), template = (env.WHATSAPP_TEMPLATE ?? '').trim() || 'olora_code', language = (env.WHATSAPP_LANG ?? '').trim() || 'en';
    if (token.length < 10 || !/^[0-9]{5,24}$/.test(phoneId)) problems.push('TEXT_PROVIDER=whatsapp needs WHATSAPP_TOKEN and WHATSAPP_PHONE_ID');
    else texter = whatsappTexter({ token, phoneId, template, language });
  } else if (textProvider === 'webhook') {
    const url = (env.TEXT_WEBHOOK_URL ?? '').trim(), token = (env.TEXT_WEBHOOK_TOKEN ?? '').trim();
    if (!/^https:\/\/[^\s]+$/.test(url) || token.length < 10) problems.push('TEXT_PROVIDER=webhook needs an https TEXT_WEBHOOK_URL and TEXT_WEBHOOK_TOKEN');
    else texter = webhookTexter({ url, token });
  } else if (textProvider === 'console') {
    if ((env.NODE_ENV ?? '') === 'production') problems.push('TEXT_PROVIDER=console is for local development and is refused when NODE_ENV=production');
    else texter = consoleTexter();
  } else if (textProvider !== 'none') problems.push('TEXT_PROVIDER must be none, whatsapp, webhook or console');
  let telegram: TelegramApi = noTelegram;
  const tgToken = (env.TELEGRAM_BOT_TOKEN ?? '').trim(), tgUser = (env.TELEGRAM_BOT_USERNAME ?? '').trim().replace(/^@/, ''), tgSecret = (env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  if (tgToken || tgUser || tgSecret) {
    if (!/^[0-9]{5,}:[A-Za-z0-9_-]{20,}$/.test(tgToken) || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(tgUser) || !/^[A-Za-z0-9_-]{16,256}$/.test(tgSecret)) problems.push('Telegram needs TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME and a TELEGRAM_WEBHOOK_SECRET of 16+ letters, digits, _ or -');
    else telegram = { configured: true, botUsername: tgUser, secret: tgSecret };
  }
  const identityManualReview = bool('IDENTITY_MANUAL_REVIEW', false);
  // Without a way to send codes nobody could satisfy the requirement, so it defaults to "on exactly when mail works".
  const requireVerifiedContact = bool('REQUIRE_VERIFIED_CONTACT', mailer.configured);
  const mk = parseMatchKeys(env.CONTACT_MATCH_KEYS, (env.NODE_ENV ?? '') === 'production'); if (mk.problem && (env.CONTACT_MATCH_KEYS ?? '').trim()) problems.push(mk.problem);
  const ek = parseKey(env.EVIDENCE_ENCRYPTION_KEY); if (ek.problem) problems.push(ek.problem);
  const kr = parseKeyring(env.EVIDENCE_ENCRYPTION_KEY, env.EVIDENCE_ENCRYPTION_KEYS); if (kr.problem && !ek.problem) problems.push(kr.problem);
  const idv = idvConfigFrom(env, problems);
  const vision = bool('PHOTO_CHECKS', true) ? new LocalVision() : noVision; // starts nothing until the first picture arrives
  const av = (env.AUTO_VERIFY ?? '').trim().toLowerCase() || 'on'; if (!['on', 'chip', 'off'].includes(av)) problems.push('AUTO_VERIFY must be on, chip or off'); const autoVerify = av as import('./checks/decide.ts').AutoMode;
  if (Object.keys(idv.providers).length && !kr.ring && !ek.key) problems.push('An identity provider is configured but EVIDENCE_ENCRYPTION_KEY is not: entered details cannot be sealed');
  if (problems.length) throw new Error('Invalid configuration:\n- ' + problems.join('\n- '));
  const requireAccountSetup = bool('REQUIRE_ACCOUNT_SETUP', true);
  const pusher = bool('PUSH_ENABLED', true) ? fcmFromEnv(process.env.FCM_SERVICE_ACCOUNT_JSON) : OFF;
  const webPusher = bool('PUSH_ENABLED', true) ? webPushFromEnv(process.env) : WEB_OFF;
  const sbUrl = (process.env.SUPABASE_URL ?? '').trim().replace(/\/+$/, ''), sbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(), bucket = (process.env.APK_BUCKET ?? 'apk').trim();
  const apkStorage = /^https:\/\//.test(sbUrl) && sbKey && /^[a-z0-9-]{3,40}$/.test(bucket) ? { url: sbUrl, serviceKey: sbKey, bucket } : null;
  const mailWebhookSecret = (env.RESEND_WEBHOOK_SECRET ?? '').trim() || null;
  if (mailWebhookSecret && !/^whsec_[A-Za-z0-9+/=]{20,}$/.test(mailWebhookSecret)) throw new Error('Invalid configuration:\n- RESEND_WEBHOOK_SECRET must be the signing secret from Resend, starting with whsec_');
  return { mailWebhookSecret, vision, autoVerify, idv, evidenceKey: kr.ring ? kr.ring.get(kr.ring.current) : ek.key, evidenceKeyring: kr.ring, contactKeys: mk.keys, pusher, webPusher, apkStorage, mailer, appBaseUrl, texter, telegram, identityManualReview, requireVerifiedContact, requireAccountSetup };
}
