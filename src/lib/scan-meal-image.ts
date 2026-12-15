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

