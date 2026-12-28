export function makeApk(o: { pack: string; build: number; version: string; size?: number }): Buffer;
export function signApk(apk: Buffer, certificate: Buffer, key: Buffer, o?: { extra?: boolean }): Promise<Buffer>;
