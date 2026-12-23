/**
 * Pack PNG buffers into a Windows `.ico`.
 *
 * ## Why this exists rather than `to-ico`
 *
 * `to-ico@1.1.5` is the last version its author published (2018) and it reaches `jimp@0.2.28` and
 * the deprecated `request`. That chain was every advisory `bun audit` had left — 12, two of them
 * critical — held by a script nobody could run (see `generate-icons.ts`'s header).
 *
 * ICO is a container, not a codec: a 6-byte directory, one 16-byte entry per image, then the
 * payloads. There is nothing to encode — `sharp` already produced the PNGs.
 *
 * ## PNG payloads, not BMP
 *
 * `to-ico` wrote uncompressed BMP/DIB, which is why the `resources/icon.ico` it produced is 361 KB
 * for seven sizes. Windows Vista and later read PNG-in-ICO, and `src-tauri/icons/icon.ico` — the
 * file Tauri bundles, produced by Tauri's own tooling — already uses PNG payloads and ships. So PNG
 * is both smaller (~24 KB for the same seven sizes) and demonstrably supported by the one consumer
 * that matters.
 *
 * ## Dimensions come from the PNG, not from the caller
 *
 * Each entry declares its own width and height, and reading them from the IHDR rather than from a
 * parallel size array means the file cannot disagree with itself. An ICO whose directory contradicts
 * its payloads is rendered at the wrong size or silently skipped, which nobody notices before it
 * ships.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** ICO caps a dimension at 256, and encodes 256 as 0 in the single byte it gets. */
const MAX_DIMENSION = 256;

const ICONDIR_SIZE = 6;
const ICONDIRENTRY_SIZE = 16;

/**
 * Width and height out of a PNG's IHDR.
 *
 * The IHDR is required by the spec to be the first chunk, so its two big-endian `uint32`s are always
 * at bytes 16 and 20. The signature is verified first: a caller that hands over a JPEG would
 * otherwise get two numbers read out of arbitrary bytes and written into the directory as truth.
 */
function readPngSize(buffer: Buffer, index: number): { width: number; height: number } {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`Image ${index} is not a PNG`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(`Image ${index} is ${width}x${height}; an ICO entry cannot exceed 256x256`);
  }
  return { width, height };
}

/** One PNG per icon size, in the order they should appear in the file. */
export function pngToIco(pngBuffers: Buffer[]): Buffer {
  if (!Array.isArray(pngBuffers) || pngBuffers.length === 0) {
    throw new Error('pngToIco needs at least one PNG buffer');
  }

  const sizes = pngBuffers.map(readPngSize);

  const header = Buffer.alloc(ICONDIR_SIZE);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon (2 would be a cursor)
  header.writeUInt16LE(pngBuffers.length, 4);

  // Every payload sits after the whole directory, so the first offset is known before any entry is
  // written — which is what lets this be one pass rather than a fixup pass.
  let offset = ICONDIR_SIZE + ICONDIRENTRY_SIZE * pngBuffers.length;

  const entries = pngBuffers.map((png, index) => {
    const { width, height } = sizes[index]!;
    const entry = Buffer.alloc(ICONDIRENTRY_SIZE);
    // 256 is written as 0: the field is one byte, so 256 does not fit and 0 is the agreed escape.
    entry.writeUInt8(width === MAX_DIMENSION ? 0 : width, 0);
    entry.writeUInt8(height === MAX_DIMENSION ? 0 : height, 1);
    entry.writeUInt8(0, 2); // palette size; 0 for truecolour
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel — sharp's PNGs are RGBA
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...pngBuffers]);
}
