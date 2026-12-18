// Email templates: Graphite & Porcelain. Table layout with inline styles (what mail clients reliably render), 560px column, system fonts, one accent button.
// Every value that came from a person is escaped. A plain-text alternative is always produced from the same content.
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = (s: string, max: number) => s.replace(/[\r\n\u2028\u2029\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const C = { paper: '#F6F4EF', card: '#FFFFFF', ink: '#1F2328', mute: '#5F646B', line: '#E3DFD6', accent: '#647CFF' } as const;
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", SERIF = "Georgia,'Times New Roman',serif";

export interface Content { subject: string; preheader: string; heading: string; paragraphs: string[]; cta?: { label: string; url: string }; note?: string }
export interface Rendered { subject: string; html: string; text: string }

/** Only https links on our own origin are allowed in a button. */
export const safeUrl = (u: string, base: string): string => { try { const x = new URL(u), b = new URL(base); return x.protocol === 'https:' && x.origin === b.origin ? x.toString() : b.origin; } catch { return base; } };

export function render(c: Content, base: string): Rendered {
  const origin = safeUrl(base, base), subject = oneLine(c.subject, 150), cta = c.cta ? { label: oneLine(c.cta.label, 40), url: safeUrl(c.cta.url, origin) } : null;
  const paras = c.paragraphs.map((p) => `<p style="margin:0 0 16px;font:400 16px/1.6 ${SANS};color:${C.ink}">${esc(p)}</p>`).join('');
  const button = cta ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px"><tr><td style="border-radius:8px;background:${C.accent}"><a href="${esc(cta.url)}" style="display:inline-block;padding:13px 22px;font:600 16px/1.2 ${SANS};color:#FFFFFF;text-decoration:none;border-radius:8px">${esc(cta.label)}</a></td></tr></table>` : '';
  const note = c.note ? `<p style="margin:0;font:400 14px/1.5 ${SANS};color:${C.mute}">${esc(c.note)}</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.paper}"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(oneLine(c.preheader, 120))}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${C.paper}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px">
<tr><td style="padding:0 4px 20px;font:600 20px/1 ${SERIF};letter-spacing:.02em;color:${C.ink}"><a href="${esc(origin)}" style="color:${C.ink};text-decoration:none">Olora</a></td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:12px;padding:32px 28px">
<h1 style="margin:0 0 20px;font:400 26px/1.25 ${SERIF};color:${C.ink}">${esc(oneLine(c.heading, 120))}</h1>${paras}${button}${note}
</td></tr>
<tr><td style="padding:20px 4px 0;font:400 13px/1.5 ${SANS};color:${C.mute}">Olora · <a href="${esc(origin)}" style="color:${C.mute}">${esc(origin.replace(/^https:\/\//, ''))}</a><br>You get this because of activity on your Olora account.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [c.heading, '', ...c.paragraphs.flatMap((p) => [p, '']), ...(cta ? [`${cta.label}: ${cta.url}`, ''] : []), ...(c.note ? [c.note, ''] : []), '—', 'Olora · ' + origin].join('\n');
  return { subject, html, text };
}

const hello = (name: string | null) => { const n = name ? oneLine(name, 60) : ''; return n ? `Hi ${n},` : 'Hello,'; };

export function welcome(base: string, name: string | null): Rendered {
  return render({ subject: 'Welcome to Olora', preheader: 'Your account is ready.', heading: 'Welcome to Olora',
    paragraphs: [hello(name), 'Your account is ready. Olora helps you reach people through the people you already know, one considered introduction at a time.', 'You decide who can find you and what is shared. Nothing is sent on your behalf without your say.'],
    cta: { label: 'Open Olora', url: base } }, base);
}
export function introductionRequested(base: string, name: string | null): Rendered {
  return render({ subject: 'A new introduction request on Olora', preheader: 'Someone asked for your help with an introduction.', heading: 'Someone asked for an introduction',
    paragraphs: [hello(name), 'A person in your network asked you to introduce them. Open Olora to see the details and decide. Nothing is passed on unless you agree.'], cta: { label: 'Review the request', url: base + '/#introductions' } }, base);
}
export function introductionConsentNeeded(base: string, name: string | null): Rendered {
  return render({ subject: 'An introduction is waiting for your answer', preheader: 'You decide whether it goes ahead.', heading: 'An introduction is waiting for you',
    paragraphs: [hello(name), 'Someone you know offered to introduce you to another member. It only goes ahead if you say yes, and nothing about you is shared before then.'], cta: { label: 'Open the introduction', url: base + '/#introductions' } }, base);
}
export function introductionAccepted(base: string, name: string | null): Rendered {
  return render({ subject: 'Your introduction was accepted', preheader: 'Good news about your introduction.', heading: 'Your introduction was accepted',
    paragraphs: [hello(name), 'An introduction you are part of was accepted. Open Olora to see what happens next.'], cta: { label: 'Open Olora', url: base + '/#introductions' } }, base);
}
export function connectionConfirmed(base: string, name: string | null): Rendered {
  return render({ subject: 'Your connection is confirmed', preheader: 'You are now connected on Olora.', heading: 'Your connection is confirmed',
    paragraphs: [hello(name), 'A connection you confirmed has now been confirmed by the other person too. It is mutual.'], cta: { label: 'See your connections', url: base } }, base);
}
/** Account security notice (password changed, and the like). `lines` are fixed sentences chosen by our code, never user input. */
export function securityNotice(base: string, subject: string, lines: string[]): Rendered {
  return render({ subject, preheader: lines[0] ?? subject, heading: subject, paragraphs: lines, note: 'If this was not you, reset your password right away from the sign-in screen.' }, base);
}
