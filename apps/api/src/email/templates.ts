// Email templates. Table layout with inline styles (what mail clients reliably render), 480px column, system fonts, one button.
// The top is the Olora thread, moving: an animated GIF on its own dark ground (web/mail-thread.gif), because mail apps run no scripts and never recolour pictures. Apps that show only still pictures show its first frame; with pictures off the name is shown.
// Every value that came from a person is escaped. A plain-text alternative is always produced from the same content.
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = (s: string, max: number) => s.replace(/[\r\n\u2028\u2029\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const TOP = '#17191B', MONO = "'SF Mono',SFMono-Regular,'Roboto Mono',Menlo,Consolas,monospace";
const C = { paper: '#F6F4EF', card: '#FFFFFF', ink: '#1F2328', mute: '#5F646B', line: '#E3DFD6', accent: '#1F2328' } as const;
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export interface Content { subject: string; preheader: string; heading: string; paragraphs: string[]; cta?: { label: string; url: string }; /** A one-time code: shown large, with a button that opens a page where one tap copies it. */ code?: string; note?: string; /** Unsubscribe link; only on messages a person may switch off. */ stop?: string | null }
export interface Rendered { subject: string; html: string; text: string }

/** Only https links on our own origin are allowed in a button. */
export const safeUrl = (u: string, base: string): string => { try { const x = new URL(u), b = new URL(base); return x.protocol === 'https:' && x.origin === b.origin ? x.toString() : b.origin; } catch { return base; } };

export function render(c: Content, base: string): Rendered {
  const origin = safeUrl(base, base).replace(/\/$/, ''), subject = oneLine(c.subject, 150), code = c.code && /^[0-9]{6}$/.test(c.code) ? c.code : null, stop = c.stop ? safeUrl(c.stop, origin) : null;
  // The code travels after the #, so opening the page sends it to no server.
  const cta = code ? { label: 'Copy code', url: `${origin}/code.html#${code}` } : c.cta ? { label: oneLine(c.cta.label, 40), url: safeUrl(c.cta.url, origin) } : null;
  const paras = c.paragraphs.map((p) => `<p class="o-ink" style="margin:0 0 14px;font:400 16px/1.55 ${SANS};color:${C.ink}">${esc(p)}</p>`).join('');
  const digits = code ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 12px"><tr><td class="o-code" align="center" style="background:${C.paper};border:1px solid ${C.line};border-radius:14px;padding:22px 8px"><span class="o-ink" style="font:600 38px/1.1 ${MONO};letter-spacing:8px;padding-left:8px;color:${C.ink};-webkit-user-select:all;user-select:all">${code}</span></td></tr></table>` : '';
  const button = cta ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:${code ? '0 0 20px' : '22px 0 20px'}"><tr><td class="o-btn" align="center" style="border-radius:14px;background:${C.accent}"><a href="${esc(cta.url)}" style="display:block;padding:16px 22px;font:600 16px/1.2 ${SANS};color:#FFFFFF;text-decoration:none;border-radius:14px">${esc(cta.label)}</a></td></tr></table>` : '';
  const fallback = cta && !code ? `<p class="o-mute" style="margin:0 0 4px;font:400 13px/1.5 ${SANS};color:${C.mute}">Button not working? Open <a class="o-mute" href="${esc(cta.url)}" style="color:${C.mute};word-break:break-all">${esc(cta.url.replace(/^https:\/\//, ''))}</a></p>` : '';
  const note = c.note ? `<p class="o-mute" style="margin:0;font:400 14px/1.5 ${SANS};color:${C.mute}">${esc(c.note)}</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>@media (prefers-color-scheme:dark){.o-bg{background:#101113!important}.o-card{background:#1E2124!important;border-color:#33373C!important}.o-code{background:#141618!important;border-color:#3A3F45!important}.o-ink{color:#F1EFEA!important}.o-mute{color:#A9AEB5!important}.o-btn{background:#F1EFEA!important}.o-btn a{color:#141618!important}}</style><title>${esc(subject)}</title></head>
<body class="o-bg" style="margin:0;padding:0;background:${C.paper}"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(oneLine(c.preheader, 120))}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="o-bg" style="background:${C.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px">
<tr><td align="center" bgcolor="${TOP}" style="background:${TOP};border-radius:20px 20px 0 0;overflow:hidden;font-size:0;line-height:0"><a href="${esc(origin)}/" style="display:block;color:#F5F5F2;text-decoration:none;font:600 26px/1.6 ${SANS}"><img src="${esc(origin)}/mail-thread.gif" width="480" alt="olora" style="display:block;width:100%;height:auto;border:0;border-radius:20px 20px 0 0;color:#F5F5F2;font:600 26px/3 ${SANS}"></a></td></tr>
<tr><td class="o-card" style="background:${C.card};border:1px solid ${C.line};border-top:0;border-radius:0 0 20px 20px;padding:28px 24px 26px">
<h1 class="o-ink" style="margin:0 0 12px;font:600 24px/1.25 ${SANS};letter-spacing:-.01em;color:${C.ink}">${esc(oneLine(c.heading, 120))}</h1>${paras}${digits}${button}${fallback}${note}
</td></tr>
<tr><td class="o-mute" align="center" style="padding:18px 4px 0;font:400 13px/1.6 ${SANS};color:${C.mute}"><a class="o-mute" href="${esc(origin)}/" style="color:${C.mute}">${esc(origin.replace(/^https:\/\//, ''))}</a>${stop ? ` · <a class="o-mute" href="${esc(stop)}" style="color:${C.mute}">Stop these emails</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [c.heading, '', ...c.paragraphs.flatMap((p) => [p, '']), ...(code ? [`Code: ${code}`, ''] : cta ? [`${cta.label}: ${cta.url}`, ''] : []), ...(c.note ? [c.note, ''] : []), '—', 'Olora · ' + origin, ...(stop ? ['Stop these emails: ' + stop] : [])].join('\n');
  return { subject, html, text };
}

const hello = (name: string | null) => { const n = name ? oneLine(name, 60) : ''; return n ? `Hi ${n},` : 'Hello,'; };

export function welcome(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'Welcome to Olora', preheader: 'Your account is ready.', heading: 'Welcome to Olora', stop,
    paragraphs: [hello(name), 'Your account is ready. Olora helps you meet people through someone you both know, and nobody is introduced until everyone agrees.', 'The best start is one person you already know.'], cta: { label: 'Find someone you know', url: base + '/?open=search' } }, base);
}
export function introductionRequested(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'A new introduction request on Olora', preheader: 'Someone asked for your help with an introduction.', heading: 'Someone asked for an introduction', stop,
    paragraphs: [hello(name), 'A person in your network asked you to introduce them to someone. You decide, and nothing is passed on unless you agree.'], cta: { label: 'See the request', url: base + '/?open=introductions' } }, base);
}
export function introductionConsentNeeded(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'An introduction is waiting for your answer', preheader: 'You decide whether it goes ahead.', heading: 'An introduction is waiting for you', stop,
    paragraphs: [hello(name), 'Someone you know offered to introduce you to another member. It goes ahead only if you say yes.'], cta: { label: 'Answer', url: base + '/?open=introductions' } }, base);
}
export function introductionAccepted(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'Your introduction was accepted', preheader: 'Good news about your introduction.', heading: 'Your introduction was accepted', stop,
    paragraphs: [hello(name), 'Everyone agreed. Open Olora to see who it is and say hello.'], cta: { label: 'Open the introduction', url: base + '/?open=introductions' } }, base);
}
export function connectionRequested(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'Someone wants to connect with you', preheader: 'You are connected only if you confirm.', heading: 'Someone wants to connect with you', stop,
    paragraphs: [hello(name), 'A member says they know you. If you do too, confirm it. If not, you can decline, and they are not told why.'], cta: { label: 'See who it is', url: base + '/?open=connections' } }, base);
}
export function connectionConfirmed(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'Your connection is confirmed', preheader: 'You are now connected on Olora.', heading: 'Your connection is confirmed', stop,
    paragraphs: [hello(name), 'You are now connected. Each of you can introduce the other to people you know.'], cta: { label: 'See your connections', url: base + '/?open=connections' } }, base);
}
export function communityApproved(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'You are in: a community accepted your request', preheader: 'You are now a member.', heading: 'You are now a member', stop,
    paragraphs: [hello(name), 'A community you asked to join has accepted you. You can leave it at any time.'], cta: { label: 'Open the community', url: base + '/?open=communities' } }, base);
}
/** Says that there is news, never what it is: an inbox may be read by someone else. */
export function checkDecided(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'News about your verification', preheader: 'Open Olora to see it.', heading: 'There is news about your verification', stop, paragraphs: [hello(name), 'Someone at Olora has looked at your check. Open Olora to see the result.'], cta: { label: 'Open verification', url: base + '/?open=verification' } }, base);
}
export function checkWaiting(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'A verification is waiting for you', preheader: 'A member asked for a check.', heading: 'A verification is waiting', stop, paragraphs: [hello(name), 'A member asked for a check and it needs a reviewer. The pictures are deleted after 14 days if nobody decides.'], cta: { label: 'Open Olora', url: base + '/?open=reviews' } }, base);
}
export function appProblem(base: string, name: string | null, stop: string | null = null): Rendered {
  return render({ subject: 'Olora reported a problem', preheader: 'Something failed on a phone or in a browser.', heading: 'The app reported a problem', stop, paragraphs: [hello(name), 'Something failed on a phone or in a browser, and the app sent a report by itself. Admin shows what happened, on which kind of phone, and how often.'], cta: { label: 'Open the report', url: base + '/?open=problems' } }, base);
}
/** Account security notice (password changed, and the like). `lines` are fixed sentences chosen by our code, never user input. */
export function securityNotice(base: string, subject: string, lines: string[]): Rendered {
  return render({ subject, preheader: lines[0] ?? subject, heading: subject, paragraphs: lines, note: 'If this was not you, reset your password right away from the sign-in screen.' }, base);
}

/** One-time codes. The code opens the subject, so it can be read (and on many phones copied) from the notification alone. */
export type CodeMail = 'signup' | 'reset' | 'contact_email' | 'password_add' | 'institution_email';
const CODES: Record<CodeMail, [subject: string, heading: string, line: string]> = {
  signup: ['is your Olora code', 'Your sign-up code', 'Enter it in Olora to finish creating your account.'],
  reset: ['is your Olora password reset code', 'Reset your password', 'Enter this code in Olora to choose a new password. Your password has not changed yet.'],
  contact_email: ['is your Olora code', 'Confirm your email', 'Enter this code in Olora to confirm this address is yours.'],
  password_add: ['is your Olora code to add a password', 'Add a password', 'Enter this code in Olora to add a password to your account.'],
  institution_email: ['is your Olora code', 'Confirm this address', 'Enter this code in Olora to confirm this address is yours.'],
};
export function codeEmail(base: string, kind: CodeMail, code: string, minutes: number): Rendered {
  const [subject, heading, line] = CODES[kind];
  return render({ subject: `${code} ${subject}`, preheader: `It works for ${minutes} minutes.`, heading, paragraphs: [line], code, note: `It works for ${minutes} minutes. Keep it to yourself: Olora never asks for it. If you did not ask for this, ignore this email.` }, base);
}
export function existingAccount(base: string): Rendered {
  return render({ subject: 'You already have an Olora account', preheader: 'Sign in as usual.', heading: 'You already have an account', paragraphs: ['Someone asked to create an Olora account with this address, which already has one.', 'Sign in as usual. If you forgot your password, choose “Forgot password?”.'], cta: { label: 'Sign in', url: base + '/' }, note: 'If this was not you, ignore this email. Nothing changed.' }, base);
}
export function googleAccount(base: string): Rendered {
  return render({ subject: 'Signing in to Olora', preheader: 'Your account signs in with Google.', heading: 'You sign in with Google', paragraphs: ['Someone asked to reset the Olora password for this address. Your account signs in with Google, so it has no password.', 'Choose “Continue with Google” to sign in.'], cta: { label: 'Sign in', url: base + '/' }, note: 'If this was not you, ignore this email. Nothing changed.' }, base);
}
