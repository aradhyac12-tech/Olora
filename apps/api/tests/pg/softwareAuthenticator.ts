// A passkey authenticator in software, for tests: real P-256 keys and signatures, laid out as WebAuthn lays them out,
// so that the server's real verification runs. Every field can be made wrong on purpose.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
// The few CBOR forms WebAuthn needs.
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
function cbor(v: unknown): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  const m = v instanceof Map ? v : new Map(Object.entries(v as object));
  return Buffer.concat([head(5, m.size), ...[...m].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
const b64 = (b: Buffer) => b.toString('base64url');

export interface Wrong { origin?: string; rpId?: string; challenge?: string; flags?: number; counter?: number; userHandle?: string; key?: KeyObject }
export class SoftwareAuthenticator {
  readonly id = randomBytes(32);
  private readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  counter = 0; userHandle = '';
  private readonly rpId: string; private readonly origin: string;
  constructor(rpId: string, origin: string) { this.rpId = rpId; this.origin = origin; }
  private client(type: string, challenge: string, w: Wrong): Buffer { return Buffer.from(JSON.stringify({ type, challenge: w.challenge ?? challenge, origin: w.origin ?? this.origin, crossOrigin: false })); }
  private authData(flags: number, counter: number, rpId: string, attested?: Buffer): Buffer {
    const c = Buffer.alloc(4); c.writeUInt32BE(counter);
    return Buffer.concat([sha(rpId), Buffer.from([flags]), c, ...(attested ? [attested] : [])]);
  }
  create(options: { challenge: string; user: { id: string } }, w: Wrong = {}) {
    this.userHandle = options.user.id;
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = cbor(new Map<number, number | Buffer>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
    const len = Buffer.alloc(2); len.writeUInt16BE(this.id.length);
    const authData = this.authData(w.flags ?? 0x45 /* present, verified, key attached */, w.counter ?? this.counter, w.rpId ?? this.rpId, Buffer.concat([Buffer.alloc(16), len, this.id, cose]));
    return { id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64(this.client('webauthn.create', options.challenge, w)), attestationObject: b64(cbor({ fmt: 'none', attStmt: {}, authData })), transports: ['internal'] } };
  }
  get(options: { challenge: string }, w: Wrong = {}) {
    const client = this.client('webauthn.get', options.challenge, w);
    const authData = this.authData(w.flags ?? 0x05 /* present, verified */, w.counter ?? ++this.counter, w.rpId ?? this.rpId);
    const signature = sign('sha256', Buffer.concat([authData, sha(client)]), w.key ?? this.keys.privateKey);
    return { id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64(client), authenticatorData: b64(authData), signature: b64(signature), userHandle: w.userHandle ?? this.userHandle } };
  }
}
