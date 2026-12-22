// Dependency-free web build: copies ./web to ./dist and writes dist/config.js from env.
// API_BASE_URL (optional) is the default server address baked into the app; users can still change it in the UI.
import { cpSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { offlineShell } from './offline-shell.mjs';
import { writeBuildInfo, publishBundle } from './ota.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'web'), out = resolve(root, 'dist');
if (!existsSync(resolve(src, 'index.html'))) { console.error('web/index.html is missing'); process.exit(1); }
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(src, out, { recursive: true });
// The phone parser for the browser: the same libphonenumber-js ("max" metadata) the server uses. Copied from the lockfile-pinned package, not typed or downloaded at build time.
const phoneLib = resolve(root, 'node_modules/libphonenumber-js/bundle/libphonenumber-max.js');
if (!existsSync(phoneLib)) { console.error('node_modules/libphonenumber-js is missing: run npm ci'); process.exit(1); }
cpSync(phoneLib, resolve(out, 'phone-lib.js'));
// Default = the Render service name in render.yaml. If Render gave your service a different URL, set API_BASE_URL at build time.
const apiBase = (process.env.API_BASE_URL ?? 'https://olora-api.onrender.com').trim().replace(/\/+$/, '');
if (!/^https:\/\/[^\s/]+$/.test(apiBase)) { console.error('API_BASE_URL must be an https origin with no path, e.g. https://olora-api.onrender.com'); process.exit(1); }
// Public client values only (Supabase URL + publishable key). Never put a service_role key here.
// Defaults are the olora project (public values); override with SUPABASE_URL / SUPABASE_ANON_KEY (set both empty to disable Google sign-in).
const supabaseUrl = (process.env.SUPABASE_URL ?? 'https://reazimolvvcatpirqqsk.supabase.co').trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY ?? 'sb_publishable_gKW4JAYDrlUc-h7_nh4WOA_Xuuphptw').trim();
// Public origin+path where THIS web app is hosted (e.g. https://olora.onrender.com/). Kept for the web build; the API uses its own PUBLIC_APP_URL for the Instagram return redirect.
const publicUrl = (process.env.PUBLIC_APP_URL ?? '').trim();
if (publicUrl && !/^https:\/\/[^\s]+$/.test(publicUrl)) { console.error('PUBLIC_APP_URL must be an https URL'); process.exit(1); }
const appScheme = (process.env.APP_SCHEME ?? 'olora').trim();
const contactEmail = (process.env.CONTACT_EMAIL ?? '').trim(); // shown on the Help screen only when set
if (contactEmail && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(contactEmail)) { console.error('CONTACT_EMAIL must be an email address'); process.exit(1); }
if (supabaseAnonKey.includes('service_role')) { console.error('refusing to bundle a service_role key'); process.exit(1); }
// Show "Create an account" for email and password. Must match PASSWORD_SIGNUP on the API, which is what actually enforces it.
const signup = (process.env.PASSWORD_SIGNUP ?? '').trim().toLowerCase();
if (signup !== '' && signup !== 'true' && signup !== 'false') { console.error('PASSWORD_SIGNUP must be true or false'); process.exit(1); }
const passwordSignup = signup === 'true';
// Offline launch (a service worker that keeps the site's own files). On unless OFFLINE=false, which also removes it from devices that have it.
const offlineSetting = (process.env.OFFLINE ?? '').trim().toLowerCase();
if (offlineSetting !== '' && offlineSetting !== 'true' && offlineSetting !== 'false') { console.error('OFFLINE must be true or false'); process.exit(1); }
const offline = offlineSetting !== 'false';
// Over-the-air updates: where the installed Android app looks for them. Set OTA_URL empty to build an app that never updates itself.
const otaUrl = (process.env.OTA_URL ?? 'https://heyolora.com/ota/manifest.json').trim();
if (otaUrl && !/^https:\/\/[^\s]+\.json$/.test(otaUrl)) { console.error('OTA_URL must be an https URL of the manifest (….json)'); process.exit(1); }
// Where people download the Android app. When set, the website offers it, and so does an app too old for an update.
const apkUrl = (process.env.ANDROID_APK_URL ?? '').trim();
if (apkUrl && !/^https:\/\/[^\s"'<>]+$/.test(apkUrl)) { console.error('ANDROID_APK_URL must be an https URL'); process.exit(1); }
// Phone push needs an APK built with google-services.json. Registering without it crashes the app natively, so it stays off until PUSH_NATIVE=1.
const pushNative = process.env.PUSH_NATIVE === '1';
// Cookie sessions for the website. Needs the API on the same site (docs/session-cookie-migration.md) and SESSION_COOKIE on the API; otherwise sign-in would not stick.
const cookieSession = process.env.WEB_SESSION_COOKIE === '1';
writeFileSync(resolve(out, 'config.js'), `window.APP_CONFIG = ${JSON.stringify({ pushNative, apiBase, supabaseUrl, supabaseAnonKey, appScheme, publicUrl, contactEmail, passwordSignup, offline, otaUrl, cookieSession })};\n`);
// Open the connection to the API while the page is still loading.
const page = resolve(out, 'index.html');
// connect-src is narrowed to the origins this build really talks to (the API, Supabase sign-in, the update manifest). img-src keeps https: because profile photos may come from any public host.
const originOf = (u) => { try { return u ? new URL(u).origin : ''; } catch { return ''; } };
const connect = ["'self'", ...new Set([apiBase, originOf(supabaseUrl), originOf(otaUrl)].filter(Boolean))].join(' ');
writeFileSync(page, readFileSync(page, 'utf8').replace("connect-src 'self' https:", () => `connect-src ${connect}`).replace('<link rel="stylesheet" href="styles.css">', () => `<link rel="preconnect" href="${apiBase.replace(/["<>]/g, '')}" crossorigin>\n<link rel="stylesheet" href="styles.css">`));
const home = readFileSync(page, 'utf8');
if (!home.includes('<p class="get-app" data-apk></p>')) { console.error('web/index.html: the download line is missing'); process.exit(1); }
// The download button always points at the API's "newest uploaded app" link; the page script (app.js) shows it only when an administrator has published one.
// ANDROID_APK_URL, if set, is a fixed fallback that is shown straight away.
const dl = `${apiBase}/v1/app/download`;
writeFileSync(page, home.replace('<p class="get-app" data-apk></p>', () => (apkUrl
  ? `<p class="get-app" data-apk data-fallback="1"><a class="button" href="${apkUrl.replace(/&/g, '&amp;')}" rel="noopener">Download for Android</a> <span class="meta" data-apk-note></span></p>`
  : `<p class="get-app" data-apk hidden><a class="button" href="${dl}" rel="noopener">Download for Android</a> <span class="meta" data-apk-note></span></p>`)));
// Contact line for the legal pages (Meta requires working privacy + deletion pages). Set CONTACT_EMAIL at build time.
const contact = (process.env.CONTACT_EMAIL ?? '').trim();
if (contact && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(contact)) { console.error('CONTACT_EMAIL must be a valid email address'); process.exit(1); }
if (!contact) console.warn('warning: CONTACT_EMAIL is not set; legal pages will not show a contact address');
// Grievance officer (India: IT Rules 2021). Published only when a real name AND a contact address are given: the page promises response times.
const officer = (process.env.GRIEVANCE_OFFICER_NAME ?? '').trim();
if (officer && !/^[^<>&"'\n]{2,80}$/.test(officer)) { console.error('GRIEVANCE_OFFICER_NAME must be a plain name'); process.exit(1); }
if (officer && !contact) { console.error('GRIEVANCE_OFFICER_NAME needs CONTACT_EMAIL'); process.exit(1); }
if (!officer) console.warn('warning: GRIEVANCE_OFFICER_NAME is not set; no grievance officer will be published');
// Publishing without the legally required contact details is blocked for production builds (Vercel production, or REQUIRE_LEGAL=1). ALLOW_MISSING_LEGAL=1 is a deliberate, logged override for a private preview.
const production = process.env.VERCEL_ENV === 'production' || process.env.REQUIRE_LEGAL === '1';
const missingLegal = [!contact && 'CONTACT_EMAIL', !officer && 'GRIEVANCE_OFFICER_NAME'].filter(Boolean);
if (production && missingLegal.length) {
  if (process.env.ALLOW_MISSING_LEGAL === '1') console.warn('WARNING: publishing without ' + missingLegal.join(' and ') + ' because ALLOW_MISSING_LEGAL=1');
  else { console.error('Production build blocked: set ' + missingLegal.join(' and ') + ' (the privacy and grievance pages must name a real contact). For a private preview only, set ALLOW_MISSING_LEGAL=1.'); process.exit(1); }
}
const grievance = officer ? `<h2>Complaints and grievance officer</h2><p>Grievance officer: ${officer}, <a href="mailto:${contact}">${contact}</a>. Write to this address about content, another member, or how your data is handled. We acknowledge a complaint within 24 hours and resolve it within seven days, sooner where the law requires it.</p>` : '';
for (const f of ['privacy.html', 'terms.html', 'data-deletion.html']) {
  const fp = resolve(out, f);
  writeFileSync(fp, readFileSync(fp, 'utf8').replace('<div data-grievance></div>', () => grievance).replace('<p data-contact></p>', contact ? `<p>Questions or requests: <a href="mailto:${contact}">${contact}</a></p>` : ''));
}
// Android passkeys: the phone allows them only if this domain names the app's signing certificate. Same setting as on the API.
const prints = (process.env.ANDROID_CERT_SHA256 ?? '').split(',').map((x) => x.replace(/[:\s]/g, '').toUpperCase()).filter(Boolean);
if (prints.some((x) => !/^[0-9A-F]{64}$/.test(x))) { console.error('ANDROID_CERT_SHA256 must be the 64 hex digits of the app signing certificate'); process.exit(1); }
if (prints.length) {
  const { appId } = JSON.parse(readFileSync(resolve(root, 'capacitor.config.json'), 'utf8'));
  mkdirSync(resolve(out, '.well-known'), { recursive: true });
  writeFileSync(resolve(out, '.well-known', 'assetlinks.json'), `${JSON.stringify([{ relation: ['delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: appId, sha256_cert_fingerprints: prints.map((x) => x.match(/../g).join(':')) } }], null, 2)}\n`);
}
// Last, from the finished files: which build this is, then the offline copy, then (for the website) the update the apps download.
const build = writeBuildInfo(out);
if (offline) offlineShell(out);
// Vercel publishes the updates. An APK build does not need them inside itself.
const publish = (process.env.OTA_PUBLISH || (process.env.VERCEL ? 'true' : '')).trim() === 'true';
if (publish) { const m = publishBundle(out, build, { apkUrl: apkUrl || null }); console.log(`update ${m.version} published (${Math.round(m.size / 1024)} KB)`); }
for (const f of ['sw.js', 'index.html', 'load.js', 'app.js', 'signin.js', 'phone-lib.js', 'contacts.js', 'network.js', 'discover.js', 'webpush.js', 'trust.js', 'staff.js', 'orb.js', 'thread.js', 'constellation.js', 'orb3d.js', 'tap.js', 'idv.js', 'university.js', 'qr-gen.js', 'qr-scan.js', 'update.js', 'gestures.js', 'styles.css', 'config.js', 'build.js', 'boot.js', 'manifest.webmanifest', 'privacy.html', 'terms.html', 'data-deletion.html', 'legal.css', 'app-icon-1024.png',
  'fonts/figtree-latin-400-normal.woff2', 'fonts/figtree-latin-500-normal.woff2', 'fonts/figtree-latin-600-normal.woff2', 'fonts/figtree.LICENSE.txt']) {
  if (!existsSync(resolve(out, f)) || statSync(resolve(out, f)).size === 0) { console.error(`dist/${f} missing or empty`); process.exit(1); }
}
console.log(`web build ok -> dist/ (api ${apiBase})`);
