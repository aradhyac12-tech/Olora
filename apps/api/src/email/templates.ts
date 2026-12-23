// Email templates: Graphite & Porcelain. Table layout with inline styles (what mail clients reliably render), 560px column, system fonts, one accent button.
// Every value that came from a person is escaped. A plain-text alternative is always produced from the same content.
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = (s: string, max: number) => s.replace(/[\r\n\u2028\u2029\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const C = { paper: '#F6F4EF', card: '#FFFFFF', ink: '#1F2328', mute: '#5F646B', line: '#E3DFD6', accent: '#1F2328' } as const;
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", SERIF = "Georgia,'Times New Roman',serif";

export interface Content { subject: string; preheader: string; heading: string; paragraphs: string[]; cta?: { label: string; url: string }; note?: string; /** Unsubscribe link; only on messages a person may switch off. */ stop?: string | null }
export interface Rendered { subject: string; html: string; text: string }

/** Only https links on our own origin are allowed in a button. */
export const safeUrl = (u: string, base: string): string => { try { const x = new URL(u), b = new URL(base); return x.protocol === 'https:' && x.origin === b.origin ? x.toString() : b.origin; } catch { return base; } };

export function render(c: Content, base: string): Rendered {
  const origin = safeUrl(base, base), subject = oneLine(c.subject, 150), cta = c.cta ? { label: oneLine(c.cta.label, 40), url: safeUrl(c.cta.url, origin) } : null, stop = c.stop ? safeUrl(c.stop, origin) : null;
  const paras = c.paragraphs.map((p) => `<p class="o-ink" style="margin:0 0 16px;font:400 16px/1.6 ${SANS};color:${C.ink}">${esc(p)}</p>`).join('');
  const fallback = cta ? `<p class="o-mute" style="margin:0 0 4px;font:400 13px/1.5 ${SANS};color:${C.mute}">If the button does not work, open <a class="o-mute" href="${esc(cta.url)}" style="color:${C.mute};word-break:break-all">${esc(cta.url.replace(/^https:\/\//, ''))}</a></p>` : '';
  const button = cta ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px"><tr><td class="o-btn" style="border-radius:8px;background:${C.accent}"><a href="${esc(cta.url)}" style="display:inline-block;padding:13px 22px;font:600 16px/1.2 ${SANS};color:#FFFFFF;text-decoration:none;border-radius:8px">${esc(cta.label)}</a></td></tr></table>` : '';
  const note = c.note ? `<p class="o-mute" style="margin:0;font:400 14px/1.5 ${SANS};color:${C.mute}">${esc(c.note)}</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>@media (prefers-color-scheme:dark){.o-bg{background:#141618!important}.o-card{background:#1E2124!important;border-color:#33373C!important}.o-ink{color:#F1EFEA!important}.o-mute{color:#A9AEB5!important}.o-btn{background:#F1EFEA!important}.o-btn a{color:#141618!important}}</style><title>${esc(subject)}</title></head>
<body class="o-bg" style="margin:0;padding:0;background:${C.paper}"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(oneLine(c.preheader, 120))}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="o-bg" style="background:${C.paper}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px">
<tr><td style="padding:0 4px 20px;font:600 20px/1 ${SERIF};letter-spacing:.02em;color:${C.ink}"><a class="o-ink" href="${esc(origin)}" style="color:${C.ink};text-decoration:none">Olora</a></td></tr>
<tr><td class="o-card" style="background:${C.card};border:1px solid ${C.line};border-radius:12px;padding:32px 28px">
<h1 class="o-ink" style="margin:0 0 20px;font:400 26px/1.25 ${SERIF};color:${C.ink}">${esc(oneLine(c.heading, 120))}</h1>${paras}${button}${fallback}${note}
</td></tr>
<tr><td class="o-mute" style="padding:20px 4px 0;font:400 13px/1.5 ${SANS};color:${C.mute}">Olora · <a class="o-mute" href="${esc(origin)}" style="color:${C.mute}">${esc(origin.replace(/^https:\/\//, ''))}</a>${stop ? `<br><a class="o-mute" href="${esc(stop)}" style="color:${C.mute}">Stop these emails</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [c.heading, '', ...c.paragraphs.flatMap((p) => [p, '']), ...(cta ? [`${cta.label}: ${cta.url}`, ''] : []), ...(c.note ? [c.note, ''] : []), '—', 'Olora · ' + origin, ...(stop ? ['Stop these emails: ' + stop] : [])].join('\n');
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
/** Account security notice (password changed, and the like). `lines` are fixed sentences chosen by our code, never user input. */
export function securityNotice(base: string, subject: string, lines: string[]): Rendered {
  return render({ subject, preheader: lines[0] ?? subject, heading: subject, paragraphs: lines, note: 'If this was not you, reset your password right away from the sign-in screen.' }, base);
}
