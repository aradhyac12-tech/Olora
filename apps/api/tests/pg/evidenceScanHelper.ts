// TEST-ONLY. A deterministic stand-in for a malware scanner so the REAL scan worker, REAL state machine and REAL PostgreSQL can be exercised.
// It is never part of the product (src/ has only the fail-closed UnavailableScanner and the clamd adapter). It flags content containing the standard EICAR marker as infected.
import { q } from './trustHarness.ts';
import { EvidenceScanWorker } from '../../src/university/scanWorker.ts';
import { keyringOf } from '../../src/university/evidence.ts';
import type { ScannerAdapter, ScanVerdict } from '../../src/university/scanner.ts';
import type { SocialPool } from '../../src/social/db.ts';

export const TEST_KEY = Buffer.alloc(32, 7); // matches the harness' fixed evidence key (see trustHarness.ts)
export class TestScanner implements ScannerAdapter {
  readonly name = 'test-double'; up = true; mode: 'normal' | 'timeout' | 'permanent' = 'normal'; calls = 0;
  async available() { return { ok: this.up, engine: 'test-double', version: '1.0', code: this.up ? undefined : 'scanner_unreachable' }; }
  async scan(bytes: Uint8Array): Promise<ScanVerdict> {
    this.calls++;
    if (this.mode === 'timeout') return { kind: 'error', engine: 'test-double', version: '1.0', code: 'scan_timeout', retryable: true };
    if (this.mode === 'permanent') return { kind: 'error', engine: 'test-double', version: '1.0', code: 'file_too_large', retryable: false };
    return Buffer.from(bytes).includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? { kind: 'infected', engine: 'test-double', version: '1.0', signature: 'Eicar-Test-Signature' } : { kind: 'clean', engine: 'test-double', version: '1.0' };
  }
}
export const workerFor = (pool: SocialPool, scanner: ScannerAdapter, key: Buffer | null = TEST_KEY) => new EvidenceScanWorker(pool, { ring: key ? keyringOf(new Map([[1, key]])) : null, scanner });
