/**
 * Compare two PNGs, and draw where they differ.
 *
 * ## Why by hand rather than a library
 *
 * `sharp` is already a dependency, used by `scripts/release/generate-icons.ts`, and it decodes a PNG to a
 * raw RGBA buffer in one call. What is left is a loop and a threshold, which is less code than
 * the wiring a comparison library would need, and it keeps the repo's dependency count where it
 * is. `.wiki/decisions/dependency-overrides.md` sets the bar for adding one.
 *
 * ## The threshold, and why there are two of them
 *
 * A per-channel threshold decides whether ONE pixel changed. PNG is lossless, so an identical
 * render gives identical bytes and this could be zero. It is 8 because the two sides can be
 * rendered by different builds of the same browser, and text antialiasing moves by a shade or two
 * when it does. A shade nobody can see is not a regression worth a failed gate.
 *
 * A fraction threshold decides whether the IMAGE changed, and it belongs to the caller: a
 * one-pixel border that moved matters on a small dialog and is noise on a full window.
 */
import sharp from 'sharp';

export type Raster = {
  data: Buffer;
  width: number;
  height: number;
};

export type DiffResult =
  | {
      kind: 'compared';
      /** Pixels whose largest channel difference is over the threshold. */
      changed: number;
      total: number;
      /** `changed / total`. What a tolerance is compared against. */
      fraction: number;
    }
  | {
      kind: 'size-mismatch';
      baseline: { width: number; height: number };
      actual: { width: number; height: number };
    };

/** How different one channel has to be before the pixel counts as changed. */
const CHANNEL_THRESHOLD = 8;

export async function decodePng(png: Uint8Array): Promise<Raster> {
  // `ensureAlpha` so both sides are four channels whatever the encoder wrote. A screenshot of an
  // opaque page can come back as RGB, and comparing a 3-channel buffer with a 4-channel one by
  // index compares a red against an alpha and reports the whole image changed.
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Which pixels differ, as a flat boolean map, plus the count.
 *
 * The map is returned rather than the picture, so a caller that only wants the number does not
 * pay for a PNG encode. `drawDiff` turns it into something to look at.
 */
export function comparePixels(
  baseline: Raster,
  actual: Raster
): { result: DiffResult; changedMap: Uint8Array | null } {
  if (baseline.width !== actual.width || baseline.height !== actual.height) {
    return {
      result: {
        kind: 'size-mismatch',
        baseline: { width: baseline.width, height: baseline.height },
        actual: { width: actual.width, height: actual.height }
      },
      changedMap: null
    };
  }

  const total = baseline.width * baseline.height;
  const changedMap = new Uint8Array(total);
  let changed = 0;

  for (let pixel = 0; pixel < total; pixel++) {
    const at = pixel * 4;
    const dr = Math.abs((baseline.data[at] ?? 0) - (actual.data[at] ?? 0));
    const dg = Math.abs((baseline.data[at + 1] ?? 0) - (actual.data[at + 1] ?? 0));
    const db = Math.abs((baseline.data[at + 2] ?? 0) - (actual.data[at + 2] ?? 0));
    const da = Math.abs((baseline.data[at + 3] ?? 0) - (actual.data[at + 3] ?? 0));
    if (Math.max(dr, dg, db, da) > CHANNEL_THRESHOLD) {
      changedMap[pixel] = 1;
      changed++;
    }
  }

  return {
    result: { kind: 'compared', changed, total, fraction: total === 0 ? 0 : changed / total },
    changedMap
  };
}

/**
 * The new render, dimmed, with the changed pixels in magenta.
 *
 * Dimmed rather than shown beside the baseline, because the question a failed gate asks is "where
 * did it move", and a side-by-side answers it by making a person compare two pictures again. The
 * base is kept visible so the marks have somewhere to be: a bare mask of changed pixels says a
 * region changed and never says which region.
 *
 * Magenta because no theme in this app uses it. Every palette here is measured and hue-assigned,
 * and a marker in a colour the interface already draws is a marker somebody has to squint at.
 */
export async function drawDiff(actual: Raster, changedMap: Uint8Array): Promise<Buffer> {
  const out = Buffer.allocUnsafe(actual.data.length);
  for (let pixel = 0; pixel < changedMap.length; pixel++) {
    const at = pixel * 4;
    if (changedMap[pixel] === 1) {
      out[at] = 255;
      out[at + 1] = 0;
      out[at + 2] = 255;
      out[at + 3] = 255;
      continue;
    }
    out[at] = Math.round((actual.data[at] ?? 0) * 0.35);
    out[at + 1] = Math.round((actual.data[at + 1] ?? 0) * 0.35);
    out[at + 2] = Math.round((actual.data[at + 2] ?? 0) * 0.35);
    out[at + 3] = 255;
  }
  return sharp(out, {
    raw: { width: actual.width, height: actual.height, channels: 4 }
  })
    .png()
    .toBuffer();
}
