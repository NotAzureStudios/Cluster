/* Unreal saves a small picture of most assets inside the .uasset itself, as a
   PNG or JPEG with its length written just before it. Finding it by that shape
   works across engine versions without reading the rest of the package. */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

export function packageThumbnail(data: Buffer): { type: string; data: Buffer } | null {
  let best: { type: string; data: Buffer } | null = null;
  for (const [type, magic] of [["image/png", PNG], ["image/jpeg", JPEG]] as const) {
    for (let at = data.indexOf(magic); at >= 0; at = data.indexOf(magic, at + 1)) {
      if (at < 12) continue;
      const length = data.readInt32LE(at - 4), width = data.readInt32LE(at - 12), height = Math.abs(data.readInt32LE(at - 8));
      if (length < 60 || at + length > data.length || width < 1 || width > 4096 || height < 1 || height > 4096) continue;
      const image = data.subarray(at, at + length);
      const whole = type === "image/png" ? image.subarray(-8, -4).toString("latin1") === "IEND" : image[length - 2] === 0xff && image[length - 1] === 0xd9;
      if (whole && (!best || length > best.data.length)) best = { type, data: image };
    }
  }
  return best;
}
