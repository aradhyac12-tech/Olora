// Proves the scanner the API will really use: reachable, answers, calls a harmless EICAR test file infected and a plain file clean.
// Run it where CLAMD_HOST is reachable (the Render shell of olora-api):  node --experimental-strip-types scripts/check-scanner.mjs
// The EICAR string is the industry-standard HARMLESS test pattern; it is not malware.
import { scannerFromEnv } from '../apps/api/src/university/scanner.ts';
const { scanner, problem } = scannerFromEnv(process.env);
if (problem) { console.error('FAIL config:', problem); process.exit(1); }
const st = await scanner.available(); console.log('scanner:', JSON.stringify(st));
if (!st.ok) { console.error('FAIL: scanner not reachable', st.code); process.exit(1); }
const eicar = new TextEncoder().encode('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
const a = await scanner.scan(eicar, { timeoutMs: 30000 }), b = await scanner.scan(new TextEncoder().encode('hello olora'), { timeoutMs: 30000 });
console.log('eicar ->', a.kind, a.kind === 'infected' ? a.signature : ''); console.log('plain ->', b.kind);
if (a.kind !== 'infected' || b.kind !== 'clean') { console.error('FAIL: unexpected verdicts'); process.exit(1); }
console.log('PASS: the scanner catches the test file and clears a plain one.');
