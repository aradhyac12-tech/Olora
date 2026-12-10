// The clamd adapter speaks clamd's documented TCP protocol. These tests run it against a local protocol STUB (a TCP server that answers VERSION and INSTREAM) to prove framing,
// verdict mapping, timeouts and outages. They prove the ADAPTER; they do not prove ClamAV itself, which was not available here (docs/PHASE4_UNIVERSITY_EVIDENCE_SECURITY.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { ClamdScanner, UnavailableScanner, scannerFromEnv } from '../src/university/scanner.ts';
import { parseKeyring } from '../src/university/evidence.ts';
import { randomBytes } from 'node:crypto';

function stub(reply: (streamed: Buffer) => string | null) {
  const seen: Buffer[] = [];
  const srv = net.createServer((s) => {
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.subarray(0, 9).toString() === 'zVERSION\0') { s.end('ClamAV 1.4.0/27000/stub\0'); return; }
      if (buf.subarray(0, 10).toString() === 'zINSTREAM\0') {
        let off = 10; const parts: Buffer[] = [];
        for (;;) { if (buf.length < off + 4) return; const n = buf.readUInt32BE(off); if (n === 0) break; if (buf.length < off + 4 + n) return; parts.push(buf.subarray(off + 4, off + 4 + n)); off += 4 + n; }
        const streamed = Buffer.concat(parts); seen.push(streamed); const r = reply(streamed); if (r !== null) s.end(r + '\0');
      }
    });
  });
  return new Promise<{ port: number; seen: Buffer[]; close: () => void }>((ok) => srv.listen(0, '127.0.0.1', () => ok({ port: (srv.address() as net.AddressInfo).port, seen, close: () => srv.close() })));
}

test('clamd adapter: VERSION, clean, infected, framing of a multi-chunk stream', async () => {
  const s = await stub((b) => (b.includes('EICAR') ? 'stream: Eicar-Signature FOUND' : 'stream: OK')); const c = new ClamdScanner('127.0.0.1', s.port);
  const st = await c.available(); assert.deepEqual([st.ok, st.engine], [true, 'clamd']); assert.match(st.version!, /^ClamAV 1\.4\.0/);
  const big = randomBytes(200_000); const v = await c.scan(big, { timeoutMs: 3000 }); assert.equal(v.kind, 'clean'); assert.ok(s.seen[0]!.equals(big), 'every byte arrived, in order, across several 64 KiB frames');
  const bad = await c.scan(Buffer.from('xxEICARxx'), { timeoutMs: 3000 }); assert.deepEqual(bad.kind === 'infected' && bad.signature, 'Eicar-Signature');
  s.close();
});
test('clamd adapter: an ERROR or garbage reply is an error, never clean; a stalled scanner times out (retryable); an unreachable one is unavailable', async () => {
  const e = await stub(() => 'INSTREAM size limit exceeded. ERROR'); let v = await new ClamdScanner('127.0.0.1', e.port).scan(Buffer.alloc(10), { timeoutMs: 3000 }); assert.deepEqual(v.kind === 'error' && [v.code, v.retryable], ['file_too_large', false]); e.close();
  const g = await stub(() => 'whatever'); v = await new ClamdScanner('127.0.0.1', g.port).scan(Buffer.alloc(10), { timeoutMs: 3000 }); assert.deepEqual(v.kind === 'error' && v.code, 'scanner_bad_reply'); g.close();
  const t = await stub(() => null); v = await new ClamdScanner('127.0.0.1', t.port).scan(Buffer.alloc(10), { timeoutMs: 300 }); assert.deepEqual(v.kind === 'error' && [v.code, v.retryable], ['scan_timeout', true]); t.close();
  const dead = await stub(() => 'stream: OK'); const p = dead.port; dead.close(); await new Promise((r) => setTimeout(r, 50));
  const st = await new ClamdScanner('127.0.0.1', p).available(); assert.equal(st.ok, false); v = await new ClamdScanner('127.0.0.1', p).scan(Buffer.alloc(10), { timeoutMs: 500 }); assert.equal(v.kind, 'error');
  assert.equal((await new ClamdScanner('127.0.0.1', p).scan(Buffer.alloc(7 * 1024 * 1024), { timeoutMs: 500 }) as { code: string }).code, 'file_too_large');
});
test('no scanner configured: unavailable and never clean; configuration is validated', async () => {
  const u = new UnavailableScanner(); assert.equal((await u.available()).ok, false); assert.equal((await u.scan()).kind, 'error');
  assert.equal(scannerFromEnv({}).scanner.name, 'none'); assert.equal(scannerFromEnv({ EVIDENCE_SCANNER: 'clamd', CLAMD_HOST: 'h', CLAMD_PORT: '3310' }).scanner.name, 'clamd');
  assert.match(scannerFromEnv({ EVIDENCE_SCANNER: 'clamd' }).problem!, /CLAMD_HOST/); assert.match(scannerFromEnv({ EVIDENCE_SCANNER: 'virustotal' }).problem!, /none or clamd/);
});
test('keyring parsing: versions, the legacy single key as version 1, and refusal of bad or conflicting input', () => {
  const a = randomBytes(32).toString('base64'), b = randomBytes(32).toString('base64');
  assert.equal(parseKeyring(a, undefined).ring!.current, 1); assert.deepEqual(parseKeyring(a, `2:${b}`).ring!.versions(), [1, 2]); assert.equal(parseKeyring(undefined, `3:${b},1:${a}`).ring!.current, 3);
  assert.ok(parseKeyring(a, `1:${b}`).problem, 'two different keys for one version is refused'); assert.ok(parseKeyring(undefined, '2:short').problem); assert.ok(parseKeyring(undefined, 'x').problem); assert.equal(parseKeyring(undefined, undefined).ring, null);
});

// Phase 4.1: private-network enforcement and outage alerting
import { isPrivateScannerHost, makeScannerMonitor } from '../src/university/scanner.ts';
test('scanner host must be private in production; public addresses are refused unless explicitly overridden', () => {
  for (const ok of ['127.0.0.1', '10.1.2.3', '172.16.0.5', '172.31.255.1', '192.168.1.9', '169.254.1.1', 'localhost', 'clamav', 'clamav.internal', 'scan.svc', 'a.b.cluster.local', '::1', 'fd12:3456::1', '[::1]']) assert.equal(isPrivateScannerHost(ok), true, ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '11.0.0.1', 'clamav.example.com', '999.1.1.1', '2001:db8::1', '1.2.3']) assert.equal(isPrivateScannerHost(bad), false, bad);
  const prod = (extra: Record<string, string> = {}) => scannerFromEnv({ EVIDENCE_SCANNER: 'clamd', NODE_ENV: 'production', CLAMD_HOST: 'clamav.example.com', ...extra });
  assert.ok(prod().problem && /private/i.test(prod().problem!), 'public host refused in production');
  assert.equal(prod().scanner.name, 'none', 'and the fail-closed scanner is what you get');
  assert.equal(prod({ CLAMD_ALLOW_PUBLIC_HOST: '1' }).problem, undefined, 'explicit operator override');
  assert.equal(prod({ CLAMD_HOST: 'clamav' }).problem, undefined); assert.equal(scannerFromEnv({ EVIDENCE_SCANNER: 'clamd', CLAMD_HOST: 'clamav.example.com' }).problem, undefined, 'not enforced outside production (local development)');
});
test('scanner monitor: one warning, an alertable outage only after a sustained failure, rate-limited reminders, one recovery line', () => {
  const lines: string[] = []; let t = 0; const log = { warn: (m: string) => lines.push('W:' + m), error: (m: string) => lines.push('E:' + m), info: (m: string) => lines.push('I:' + m) };
  const mon = makeScannerMonitor(log, { outageAfterMs: 600_000, remindMs: 1_800_000 }, () => t);
  mon(true); assert.deepEqual(lines, []);
  for (let i = 0; i < 5; i++) { mon(false, 'scanner_unreachable'); t += 60_000; } assert.deepEqual(lines, ['W:scanner.down'], 'a short blip is only a warning, logged once');
  t += 600_000; mon(false); assert.deepEqual(lines, ['W:scanner.down', 'E:scanner.outage'], 'sustained: alert');
  for (let i = 0; i < 10; i++) { t += 60_000; mon(false); } assert.equal(lines.filter((l) => l === 'E:scanner.outage').length, 1, 'no flood inside the reminder window');
  t += 1_800_000; mon(false); assert.equal(lines.filter((l) => l === 'E:scanner.outage').length, 2, 'a reminder after the window');
  mon(true); mon(true); assert.equal(lines.filter((l) => l === 'I:scanner.recovered').length, 1);
});

// Phase 4.1: evidence validation hardening (docs/PHASE4_1_FINAL_REPORT.md, section "File validation")
import { inspect, refusal } from '../src/university/evidence.ts';
const mkPdf = (body: string) => Buffer.from(`%PDF-1.4\n${body}\ntrailer\n<< /Root 1 0 R >>\nxref\n0 1\n%%EOF\n`, 'latin1');
test('PDF active content is detected even when its name is hex-escaped; compressed object streams are flagged for the reviewer', () => {
  for (const evil of ['/J#61vaScript', '/#4aS', '/Open#41ction', '/#52ichMedia', '/L#61unch', '/Java#53cript']) { const c = inspect(mkPdf(`1 0 obj << ${evil} (x) >> endobj`), 'application/pdf'); assert.equal(refusal(c), 'active_content', evil); }
  assert.equal(refusal(inspect(mkPdf('1 0 obj << /Type /Catalog >> endobj'), 'application/pdf')), null, 'a plain PDF is not refused');
  assert.ok(inspect(mkPdf('1 0 obj << /Type /ObjStm >> endobj'), 'application/pdf').indicators.includes('pdf_has_object_streams'));
  assert.equal(refusal(inspect(mkPdf('1 0 obj << /#45ncrypt 5 0 R >> endobj'), 'application/pdf')), 'encrypted');
});
test('validation stays linear and fail-closed on hostile input: huge, repetitive, truncated and non-PDF bytes finish quickly and are refused or flagged, never throw', () => {
  const big = (chunk: string) => Buffer.from(chunk.repeat(Math.floor(6 * 1024 * 1024 / chunk.length)), 'latin1');
  for (const chunk of ['(', '#', '#4', '/', '<<', '%%EOF', '/JavaScript ', '\\']) { const t0 = Date.now(); const c = inspect(Buffer.concat([Buffer.from('%PDF-1.7\n'), big(chunk)]), 'application/pdf'); assert.ok(Date.now() - t0 < 3000, `"${chunk}" took ${Date.now() - t0} ms`); assert.ok(c.kind === 'pdf'); }
  assert.equal(refusal(inspect(Buffer.from('%PDF-1.4 truncated'), 'application/pdf')), 'corrupt');
  assert.equal(inspect(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'image/jpeg').structurallyValid, false, 'a truncated JPEG is not valid');
});
