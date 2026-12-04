// Outbound email behind one small interface. With no provider configured nothing is "sent" and the API says so; it never pretends.
export interface MailMessage { to: string; subject: string; text: string }
export interface Mailer { readonly name: string; readonly configured: boolean; send(msg: MailMessage): Promise<void> }

export const noMailer: Mailer = { name: 'none', configured: false, send: async () => { throw new Error('mail_not_configured'); } };

/** LOCAL DEVELOPMENT ONLY: prints the message (including the one-time code) to stdout. config.ts refuses it when NODE_ENV=production. */
export const consoleMailer = (write: (s: string) => void = (s) => { process.stdout.write(s); }): Mailer => ({
  name: 'console', configured: true,
  send: async (m) => { write(`\n--- DEV MAIL (not delivered) ---\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n--------------------------------\n`); },
});

/** Resend HTTP API. Covered by tests with a fake fetch only; it has not been exercised against the live service. */
export function resendMailer(o: { apiKey: string; from: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Mailer {
  const f = o.fetchImpl ?? fetch;
  return {
    name: 'resend', configured: true,
    async send(m) {
      const res = await f('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: `Bearer ${o.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: o.from, to: [m.to], subject: m.subject, text: m.text }), signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
      });
      if (!res.ok) throw new Error(`mail_http_${res.status}`); // never include the response body: it may echo the address
    },
  };
}
