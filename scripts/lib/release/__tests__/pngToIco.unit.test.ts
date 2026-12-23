import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { pngToIco } from '../pngToIco';

/**
 * The ICO writer behind the app icon script. ICO is a container rather than a codec, so it needs
 * no dependency.
 *
 * Everything here parses the OUTPUT. An ICO whose directory disagrees with its payloads is
 * rendered at the wrong size or silently skipped by Windows, and nobody notices before it ships.
 * So the entries are read back and cross-checked against the PNGs they point at.
 */
describe('pngToIco', () => {
  const ROOT = REPO_ROOT;
  const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /** One valid PNG at the given size, built by hand (no sharp), so this stays a unit test. */
  function png(width: number, height: number): Buffer {
    const signature = PNG_SIGNATURE;
    const ihdrBody = Buffer.alloc(17);
    ihdrBody.write('IHDR', 0, 'ascii');
    ihdrBody.writeUInt32BE(width, 4);
    ihdrBody.writeUInt32BE(height, 8);
    ihdrBody.writeUInt8(8, 12); // bit depth
    ihdrBody.writeUInt8(6, 13); // colour type: RGBA
    const length = Buffer.alloc(4);
    length.writeUInt32BE(13, 0); // IHDR payload is 13 bytes, excluding the type
    const crc = Buffer.alloc(4);
    // Padding stands in for the rest of the file. Nothing here decodes pixels; the writer only
    // reads the IHDR and the byte length, and both are real.
    return Buffer.concat([signature, length, ihdrBody, crc, Buffer.alloc(width * 4, 0x7f)]);
  }

  interface Entry {
    width: number;
    height: number;
    planes: number;
    bpp: number;
    bytes: number;
    offset: number;
    isPng: boolean;
  }

  function parse(ico: Buffer): { type: number; entries: Entry[] } {
    expect(ico.readUInt16LE(0)).toBe(0); // reserved
    const count = ico.readUInt16LE(4);
    const entries: Entry[] = [];
    for (let i = 0; i < count; i++) {
      const o = 6 + i * 16;
      const offset = ico.readUInt32LE(o + 12);
      const bytes = ico.readUInt32LE(o + 8);
      entries.push({
        // 0 in the byte means 256: the field is one byte and 256 does not fit.
        width: ico[o] === 0 ? 256 : ico[o]!,
        height: ico[o + 1] === 0 ? 256 : ico[o + 1]!,
        planes: ico.readUInt16LE(o + 4),
        bpp: ico.readUInt16LE(o + 6),
        bytes,
        offset,
        isPng: ico.subarray(offset, offset + 8).equals(PNG_SIGNATURE)
      });
    }
    return { type: ico.readUInt16LE(2), entries };
  }

  it('writes a directory whose entries point at the PNGs they describe', () => {
    const inputs = [png(16, 16), png(32, 32), png(256, 256)];
    const ico = pngToIco(inputs);
    const { type, entries } = parse(ico);

    expect(type).toBe(1); // icon, not cursor
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.width)).toEqual([16, 32, 256]);

    // The cross-check that matters: slice each payload back out and compare it to what went in.
    inputs.forEach((input, i) => {
      const entry = entries[i]!;
      expect(entry.bytes).toBe(input.length);
      expect(ico.subarray(entry.offset, entry.offset + entry.bytes)).toEqual(input);
    });

    // And nothing is left over or overlapping: the last payload ends at the end of the file.
    const last = entries.at(-1)!;
    expect(last.offset + last.bytes).toBe(ico.length);
  });

  it('encodes 256 as a zero byte, the way the format requires', () => {
    const ico = pngToIco([png(256, 256)]);

    // Read the raw byte, not the parsed value: this is the one field a reader gets wrong.
    expect(ico[6]).toBe(0);
    expect(ico[7]).toBe(0);
    expect(parse(ico).entries[0]!.width).toBe(256);
  });

  /**
   * The header fields a hand-rolled ICO writer gets wrong, plus the claim that the file on disk
   * carries the size set the generator declares. That second check fails if someone edits
   * `ICON_SIZES.win` and does not re-run `bun run icons`. `scripts/release/generate-icons.ts` writes the
   * file with `pngToIco`, so the file is not an independent reference for the writer itself.
   */
  it('writes the header fields a reader depends on', () => {
    const mine = parse(pngToIco([png(256, 256), png(48, 48), png(32, 32), png(16, 16)]));

    expect(mine.type).toBe(1);
    expect(mine.entries.every((e) => e.planes === 1)).toBe(true);
    expect(mine.entries.every((e) => e.bpp === 32)).toBe(true);
    expect(mine.entries.every((e) => e.isPng)).toBe(true);
  });

  /**
   * The order is LARGEST FIRST, and that is a rendering decision rather than a style.
   *
   * `tauri-codegen`'s `CachedIcon::new_ico` takes `icon_dir.entries()[0]`, decodes that ONE frame
   * to RGBA and compiles it into the binary as `default_window_icon`, which is what Windows draws
   * in the taskbar, the title bar and Alt-Tab, at whatever size each of them wants. Windows itself
   * reads the whole file and picks the right frame; Tauri reads one.
   *
   * So a file starting with its 16x16 frame hands the taskbar a 16x16 bitmap to blow up. Reversing
   * `ICO_FRAME_ORDER` fails here.
   */
  it('ships icon.ico largest-frame-first, because Tauri compiles in entries()[0]', () => {
    const shipped = parse(readFileSync(join(ROOT, 'src-tauri/icons/icon.ico')));

    // `ICON_SIZES.win` in scripts/release/generate-icons.ts sorted by `ICO_FRAME_ORDER`, which is what
    // wrote the file. It fails if someone edits either and does not re-run `bun run icons`.
    expect(shipped.entries.map((e) => e.width)).toEqual([256, 128, 64, 48, 32, 24, 16]);
    expect(shipped.entries[0]?.width).toBe(256);
    expect(shipped.type).toBe(1);
    expect(shipped.entries.every((e) => e.planes === 1)).toBe(true);
    expect(shipped.entries.every((e) => e.bpp === 32)).toBe(true);
    expect(shipped.entries.every((e) => e.isPng)).toBe(true);
  });

  it('refuses input it cannot describe honestly', () => {
    // A non-PNG would otherwise have two numbers read out of arbitrary bytes and written into the
    // directory as its dimensions.
    expect(() => pngToIco([Buffer.from('not a png at all, really')])).toThrow(/not a PNG/);
    expect(() => pngToIco([png(512, 512)])).toThrow(/cannot exceed 256/);
    expect(() => pngToIco([])).toThrow(/at least one/);
    expect(() => pngToIco(png(16, 16) as never)).toThrow(/at least one/);
  });
});
