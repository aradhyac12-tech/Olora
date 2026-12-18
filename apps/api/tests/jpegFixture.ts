// The smallest structure cleanJpeg accepts: it checks segments, not pixels.
export const segment = (marker: number, body: Buffer): Buffer => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
export function jpeg(o: { side?: number; scan?: number; frame?: boolean; extra?: Buffer[]; tail?: Buffer } = {}): Buffer {
  const frame = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]); frame.writeUInt16BE(o.side ?? 64, 1); frame.writeUInt16BE(o.side ?? 64, 3);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...(o.extra ?? []), segment(0xdb, Buffer.alloc(65, 1)), ...(o.frame === false ? [] : [segment(0xc0, frame)]),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.alloc(o.scan ?? 64, 0x2a), Buffer.from([0xff, 0x00, 0xff, 0xd0, 0x2a, 0xff, 0xd9]), o.tail ?? Buffer.alloc(0)]);
}
