// Sending a one-time code to a phone number, behind one small interface (like mailer.ts). With nothing configured nothing is
// sent and the API says so; it never pretends. Which provider carries the message is configuration, not code.
export interface Texter { readonly name: string; readonly configured: boolean; send(to: string, code: string): Promise<void> }

export const noTexter: Texter = { name: 'none', configured: false, send: async () => { throw new Error('text_not_configured'); } };

/** LOCAL DEVELOPMENT ONLY: prints the code. config.ts refuses it when NODE_ENV=production. */
export const consoleTexter = (write: (s: string) => void = (s) => { process.stdout.write(s); }): Texter => ({
  name: 'console', configured: true, send: async (to, code) => { write(`\n--- DEV TEXT (not delivered) ---\nTo: ${to}\nCode: ${code}\n--------------------------------\n`); },
});

/**
 * WhatsApp Cloud API (Meta). The code goes out in an approved "authentication" message template whose body has one {{1}} for the
 * code and a copy-code button. Needs a WhatsApp Business account, a phone number id, a permanent access token and the approved
 * template. Covered by tests with a fake fetch only; it has not been exercised against the live service.
 */
export function whatsappTexter(o: { token: string; phoneId: string; template: string; language: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Texter {
  const f = o.fetchImpl ?? fetch;
  return {
    name: 'whatsapp', configured: true,
    async send(to, code) {
      const res = await f(`https://graph.facebook.com/v21.0/${encodeURIComponent(o.phoneId)}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
        body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/^\+/, ''), type: 'template', template: { name: o.template, language: { code: o.language }, components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }] } }),
      });
      if (!res.ok) throw new Error(`text_http_${res.status}`); // never include the body: it may echo the number
    },
  };
}

/**
 * Any other carrier: POSTs {"to","code","text"} as JSON with a bearer token to a URL you control. This is how a free route works:
 * point it at a small relay, or at an Android phone running an SMS-gateway app, that sends the text from its own SIM.
 */
export function webhookTexter(o: { url: string; token: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Texter {
  const f = o.fetchImpl ?? fetch;
  return {
    name: 'webhook', configured: true,
    async send(to, code) {
      const res = await f(o.url, { method: 'POST', headers: { Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
        body: JSON.stringify({ to, code, text: `Your Olora verification code is ${code}. It expires in 10 minutes.` }) });
      if (!res.ok) throw new Error(`text_http_${res.status}`);
    },
  };
}
