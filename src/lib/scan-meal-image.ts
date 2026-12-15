/**
 * P3-H4: magic-byte check — declared MIME is attacker-controlled,
 * so verify the actual header bytes match the declared family
 * before quota claim / provider call. Covers every allowlisted
 * type: JPEG (incl. image/jpg alias), PNG, WebP (RIFF....WEBP),
 * HEIC/HEIF (ISO-BMFF ftyp box with a HEIF-family major brand).
 * A polyglot that starts with a real image header still passes —
 * this stops non-image payloads being forwarded to vision
 * providers, it is not a full image decode.
 */
const HEIF_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs',
  'mif1', 'mif2', 'msf1', 'heif', 'avif',
]);
export function imageMagicMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  const b = bytes;
  switch (mimeType) {
    case 'image/jpeg':
    case 'image/jpg':
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return (
        b.length >= 8 &&
        b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
        b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
      );
    case 'image/webp':
      return (
        b.length >= 12 &&
        String.fromCharCode(...b.slice(0, 4)) === 'RIFF' &&
        String.fromCharCode(...b.slice(8, 12)) === 'WEBP'
      );
    case 'image/heic':
    case 'image/heif':
      return (
        b.length >= 12 &&
        String.fromCharCode(...b.slice(4, 8)) === 'ftyp' &&
        HEIF_BRANDS.has(String.fromCharCode(...b.slice(8, 12)).toLowerCase())
      );
    default:
      return false;
  }
}


/**
 * Batch 17 (polyglot/huge-dimension LOW): a 2 MB PNG can declare
 * 100,000x100,000 dimensions (decompression bomb for provider
 * decoders) and a polyglot can carry a valid magic header over
 * non-image content. Parse dimensions from the header bytes and
 * cap them before quota/provider. Legit client photos are
 * 800px JPEGs; direct-API 4K photos still pass.
 * Returns null when dimensions cannot be parsed (truncated /
 * polyglot header) — callers reject those for PNG/JPEG/WebP.
 * HEIC/HEIF dimension boxes (ispe) are not parsed: returns
 * 'unknown' and the byte cap + provider remain the bound.
 */
export const MAX_IMAGE_DIMENSION_PX = 8192;
export const MAX_IMAGE_PIXELS = 25_000_000;

export type ImageDimensions =
  | { width: number; height: number }
  | 'unknown'
  | null;

export function parseImageDimensions(
  bytes: Uint8Array,
  mimeType: string,
): ImageDimensions {
  const b = bytes;
  const u32be = (o: number) =>
    ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u16be = (o: number) => (b[o] << 8) | b[o + 1];
  const u24le = (o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  const u32le = (o: number) =>
    (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  switch (mimeType) {
    case 'image/png': {
      // IHDR must be the first chunk: length(4) 'IHDR' width height.
      if (b.length < 24) return null;
      if (String.fromCharCode(...b.slice(12, 16)) !== 'IHDR') return null;
      return { width: u32be(16), height: u32be(20) };
    }
    case 'image/jpeg':
    case 'image/jpg': {
      // Walk markers to a Start-Of-Frame (C0-CF except C4/C8/CC).
      let o = 2;
      while (o + 9 <= b.length) {
        if (b[o] !== 0xff) return null;
        let marker = b[o + 1];
        while (marker === 0xff && o + 2 < b.length) {
          o += 1;
          marker = b[o + 1];
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          o += 2;
          continue;
        }
        if (o + 4 > b.length) return null;
        const segmentLength = u16be(o + 2);
        if (segmentLength < 2) return null;
        const isSof =
          marker >= 0xc0 && marker <= 0xcf &&
          marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
          if (o + 9 > b.length) return null;
          return { height: u16be(o + 5), width: u16be(o + 7) };
        }
        if (marker === 0xda) return null; // SOS before SOF: no frame header
        o += 2 + segmentLength;
      }
      return null;
    }
    case 'image/webp': {
      if (b.length < 21) return null;
      const chunk = String.fromCharCode(...b.slice(12, 16));
      if (chunk === 'VP8X') {
        if (b.length < 30) return null;
        return { width: u24le(24) + 1, height: u24le(27) + 1 };
      }
      if (chunk === 'VP8L') {
        if (b.length < 25 || b[20] !== 0x2f) return null;
        const bits = u32le(21);
        return {
          width: (bits & 0x3fff) + 1,
          height: ((bits >> 14) & 0x3fff) + 1,
        };
      }
      if (chunk === 'VP8 ') {
        // Lossy keyframe: 3-byte frame tag, 3-byte magic, scale+dims.
        if (b.length < 30) return null;
        if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
        return {
          width: (b[26] | (b[27] << 8)) & 0x3fff,
          height: (b[28] | (b[29] << 8)) & 0x3fff,
        };
      }
      return null;
    }
    case 'image/heic':
    case 'image/heif':
      return 'unknown';
    default:
      return null;
  }
}

/** True when parsed dimensions are within caps ('unknown' passes). */
export function imageDimensionsWithinCaps(dims: ImageDimensions): boolean {
  if (dims === 'unknown') return true;
  if (dims === null) return false;
  const { width, height } = dims;
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_IMAGE_DIMENSION_PX &&
    height <= MAX_IMAGE_DIMENSION_PX &&
    width * height <= MAX_IMAGE_PIXELS
  );
}
