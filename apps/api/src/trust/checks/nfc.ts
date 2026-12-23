// Boundary for reading a passport's chip (ICAO Doc 9303 parts 10 to 12). NOTHING implements it yet, no screen offers it and no result can come from it. See docs/TRUST_CHECKS.md, "Passport chip".
// Reading a chip and proving it authentic are different results on purpose: a copied or home-made chip can be read perfectly well.
export type ChipAccess = 'pace' | 'bac';
export interface ChipRead { access: ChipAccess; /** EF.SOD, the signed list of hashes, untouched. */ securityObject: Uint8Array; /** Data groups as read, by number (DG1 = the printed lines, DG2 = the photo). */ groups: ReadonlyMap<number, Uint8Array> }
export type ChipVerdict =
  | { authentic: true; issuer: string; signerSerial: string }
  | { authentic: false; reason: 'hash_mismatch' | 'signature_invalid' | 'unknown_issuer' | 'certificate_expired' | 'certificate_revoked' | 'trust_list_missing' | 'trust_list_outdated' | 'unsupported_algorithm' };
/** In the Android app: the key to the chip comes from the printed lines (number, birth date, expiry). */
export interface ChipReader { available(): Promise<'ready' | 'off' | 'missing'>; read(key: { number: string; dob: string; expiry: string }): Promise<ChipRead> }
/** On the server only: Passive Authentication. Hash every group, compare with the signed list, check its signature, then the signer against the issuing country's certificate. */
export interface ChipVerifier { verify(read: ChipRead, now: Date): Promise<ChipVerdict> }
export interface TrustList { readonly updatedAt: Date; readonly maxAgeDays: number; issuer(country: string, authorityKeyId: string): Uint8Array | null; revoked(country: string, serial: string): boolean }
export const chip: { reader: ChipReader | null; verifier: ChipVerifier | null } = { reader: null, verifier: null };
