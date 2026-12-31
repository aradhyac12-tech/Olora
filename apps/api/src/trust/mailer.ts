// Outbound email behind one small interface. With no provider configured nothing is "sent" and the API says so; it never pretends.
export interface MailMessage {
  to: string; subject: string; text: string;
  /** Optional HTML body (rendered by email/templates.ts). `text` is always present as the plain alternative. */
  html?: string;
  /** Extra headers our own code chose (List-Unsubscribe). Never built from what a person typed. */
  headers?: Record<string, string>;
  /** Lets the provider drop a duplicate if a retry races a slow success. */
  idempotencyKey?: string;
}
export interface SendResult { id: string | null }
/** Where links and pictures in emails point when nothing else is configured. */
export const MAIL_BASE = 'https://heyolora.com';
export interface Mailer { readonly name: string; readonly configured: boolean; /** The website's https origin (APP_BASE_URL). */ readonly base?: string; send(msg: MailMessage): Promise<SendResult | void> }

/** A delivery failure. `permanent` means retrying cannot help (bad address, rejected sender, bad key); the code never contains the address or a response body. */
export class MailError extends Error {
  readonly permanent: boolean; readonly status: number | null;
  constructor(code: string, permanent: boolean, status: number | null = null) { super(code); this.name = 'MailError'; this.permanent = permanent; this.status = status; }
}

export const noMailer: Mailer = { name: 'none', configured: false, send: async () => { throw new MailError('mail_not_configured', true); } };

/** LOCAL DEVELOPMENT ONLY: prints the message (including the one-time code) to stdout. config.ts refuses it when NODE_ENV=production. */
export const consoleMailer = (write: (s: string) => void = (s) => { process.stdout.write(s); }): Mailer => ({
  name: 'console', configured: true,
  send: async (m) => { write(`\n--- DEV MAIL (not delivered) ---\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n--------------------------------\n`); return { id: null }; },
});

/** A recipient or subject that could smuggle a header or a second recipient. Checked again here even though callers validate. */
const SAFE_ADDRESS = /^[^\s@<>,;"'\\\r\n]{1,64}@[^\s@<>,;"'\\\r\n]{1,255}\.[^\s@<>,;"'\\\r\n]{2,}$/;
export const validRecipient = (a: unknown): a is string => typeof a === 'string' && a.length <= 320 && SAFE_ADDRESS.test(a);
const noBreaks = (s: string) => !/[\r\n\u2028\u2029]/.test(s);

/**
 * Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). One request, no extra package.
 * Covered by tests with a fake fetch only; it has not been exercised against the live service.
 * Failure classes: 400/401/403/404/422 are permanent (do not retry); 408/409/429/5xx and network errors are transient.
 */
export function resendMailer(o: { apiKey: string; from: string; base?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Mailer {
  const f = o.fetchImpl ?? fetch;
  return {
    name: 'resend', configured: true, base: o.base,
    async send(m) {
      if (!validRecipient(m.to) || !noBreaks(m.subject) || m.subject.length > 200) throw new MailError('mail_invalid_message', true);
      let res: Response;
      try {
        res = await f('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${o.apiKey}`, 'Content-Type': 'application/json', ...(m.idempotencyKey ? { 'Idempotency-Key': m.idempotencyKey.slice(0, 256) } : {}) },
          body: JSON.stringify({ from: o.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.headers ? { headers: m.headers } : {}) }), signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
        });
      } catch { throw new MailError('mail_network', false); }
      if (!res.ok) throw new MailError(`mail_http_${res.status}`, ![408, 409, 425, 429].includes(res.status) && res.status < 500, res.status); // never include the response body: it may echo the address
      let id: string | null = null;
      try { const j = (await res.json()) as { id?: unknown }; if (typeof j.id === 'string' && j.id.length <= 100) id = j.id; } catch { /* a missing id does not undo a delivery */ }
      return { id };
    },
  };
}
