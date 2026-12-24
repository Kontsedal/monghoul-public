/**
 * Generate every app icon from one source image.
 *
 * ```sh
 * bun run icons                  # from logo.svg
 * bun run icons -- other.png     # from any raster or vector sharp can read
 * ```
 *
 * sharp reads SVG and PNG alike. It never runs `npm install`, which fails from this root
 * (`.wiki/pitfalls/npm-and-npx-cannot-run-from-this-root.md`).
 */
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';
import { pngToIco } from '../lib/release/pngToIco';

const ROOT_DIR = join(dirname(Bun.main), '..', '..');
const BUILD_DIR = join(ROOT_DIR, 'build');
/** The files `tauri.conf.json`'s `bundle.icon` lists. */
const TAURI_ICONS_DIR = join(ROOT_DIR, 'src-tauri', 'icons');
const TEMP_DIR = join(ROOT_DIR, '.icon-temp');

/** Sizes per platform; `all` renders each distinct size once. Windows is separate. */
const ICON_SIZES = {
  mac: [16, 32, 128, 256, 512],
  win: [16, 24, 32, 48, 64, 128, 256],
  linux: [16, 32, 48, 64, 128, 256, 512, 1024],
  /** The standalone `icon.png`. */
  main: 512
} as const;

/**
 * The macOS grid margin of `logo.svg` (100 of 1024 per side). Windows draws icons edge to edge, so
 * its set is cropped to the tile; a source not on this grid loses a tenth of its edge.
 */
const MAC_GRID_INSET_RATIO = 100 / 1024;

/** The canvas the Windows crop is taken from, before it is resized down to each size. */
const WIN_RENDER_SIZE = 1024;

/**
 * Largest frame first: `tauri-codegen` compiles `entries()[0]` as the window icon, so a small first
 * frame blurs the taskbar icon.
 */
const ICO_FRAME_ORDER = (a: number, b: number): number => b - a;

/** The source, from `argv` or the first of these that exists. */
function resolveSource(): string {
  const explicit = process.argv[2];
  if (explicit) {
    const path = join(ROOT_DIR, explicit);
    const candidate = existsSync(explicit) ? explicit : path;
    if (!existsSync(candidate)) {
      console.error(`❌ ${explicit} not found`);
      process.exit(1);
    }
    return candidate;
  }
  const candidate = join(ROOT_DIR, 'logo.svg');
  if (existsSync(candidate)) return candidate;
  console.error('❌ No logo.svg in the project root, and no source given');
  process.exit(1);
}

/** `sharp` is a native devDependency, so a missing one is a broken install. */
function requireSharp(): void {
  try {
    require.resolve('sharp');
  } catch {
    console.error('❌ `sharp` is not installed. Run `bun install` and try again.');
    process.exit(1);
  }
}

async function generateIcons(): Promise<void> {
  requireSharp();
  const source = resolveSource();
  console.log(`🎨 Generating app icons from ${basename(source)}\n`);

  for (const dir of [BUILD_DIR, TAURI_ICONS_DIR, TEMP_DIR]) {
    mkdirSync(dir, { recursive: true });
  }

  try {
    console.log('📸 Rendering each size...');
    const all = [
      ...new Set([...ICON_SIZES.mac, ...ICON_SIZES.win, ...ICON_SIZES.linux, ICON_SIZES.main])
    ].sort((a, b) => a - b);

    const png = new Map<number, Buffer>();
    for (const size of all) {
      const buffer = await sharp(source).resize(size, size).png().toBuffer();
      png.set(size, buffer);
      writeFileSync(join(TEMP_DIR, `icon-${size}.png`), buffer);
      console.log(`  ✓ ${size}x${size}`);
    }

    console.log('\n🪟 Rendering the Windows sizes without the macOS margin...');
    const winPng = await renderWindowsSizes(source);

    /** Reads through the map so a size missing from `all` fails here rather than writing nothing. */
    const at = (size: number): Buffer => {
      const buffer = png.get(size);
      if (!buffer) throw new Error(`No ${size}x${size} was rendered`);
      return buffer;
    };

    console.log('\n🖼️  icon.png');
    writeFileSync(join(BUILD_DIR, 'icon.png'), at(ICON_SIZES.main));
    console.log('  ✓ build/icon.png');

    // PNG payloads, not the BMP `to-ico` wrote — see `lib/release/pngToIco.ts`. Largest FIRST — see
    // `ICO_FRAME_ORDER`.
    console.log('\n🪟 icon.ico');
    const ico = pngToIco(
      [...ICON_SIZES.win].sort(ICO_FRAME_ORDER).map((size) => {
        const buffer = winPng.get(size);
        if (!buffer) throw new Error(`No ${size}x${size} Windows render`);
        return buffer;
      })
    );
    writeFileSync(join(BUILD_DIR, 'icon.ico'), ico);
    console.log(`  ✓ build/icon.ico (${ICON_SIZES.win.length} sizes, ${ico.length} bytes)`);

    console.log('\n🍎 icon.icns');
    writeIcns();

    console.log('\n🐧 Linux icon set');
    const linuxDir = join(BUILD_DIR, 'icons');
    mkdirSync(linuxDir, { recursive: true });
    for (const size of ICON_SIZES.linux) {
      writeFileSync(join(linuxDir, `${size}x${size}.png`), at(size));
    }
    console.log('  ✓ build/icons/');

    /*
     * The bundled set last, so a failure never half-updates it. `icon.icns` must hold a 1024px
     * image,
     * or App Store Connect refuses the bundle (error 90236).
     */
    console.log('\n📦 src-tauri/icons (the set tauri.conf.json bundles)');
    writeFileSync(join(TAURI_ICONS_DIR, 'icon.png'), at(ICON_SIZES.main));
    writeFileSync(join(TAURI_ICONS_DIR, 'icon.ico'), ico);
    for (const size of [32, 128, 256]) {
      writeFileSync(join(TAURI_ICONS_DIR, `${size}x${size}.png`), at(size));
    }
    copyFileSync(join(BUILD_DIR, 'icon.icns'), join(TAURI_ICONS_DIR, 'icon.icns'));
    console.log('  ✓ icon.png, icon.ico, icon.icns, 32x32.png, 128x128.png, 256x256.png');

    console.log('\n✨ Done. src-tauri/icons/*, build/icon.{png,ico,icns}, build/icons/*\n');
  } catch (error) {
    console.error('\n❌ Icon generation failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    rmSync(TEMP_DIR, { recursive: true, force: true });
  }
}

/** Crop once at `WIN_RENDER_SIZE`, then resize, so every size crops the same fraction. */
async function renderWindowsSizes(source: string): Promise<Map<number, Buffer>> {
  const canvas = await sharp(source).resize(WIN_RENDER_SIZE, WIN_RENDER_SIZE).png().toBuffer();
  const inset = Math.round(WIN_RENDER_SIZE * MAC_GRID_INSET_RATIO);
  const side = WIN_RENDER_SIZE - inset * 2;
  const tile = await sharp(canvas)
    .extract({ left: inset, top: inset, width: side, height: side })
    .png()
    .toBuffer();

  const out = new Map<number, Buffer>();
  for (const size of ICON_SIZES.win) {
    out.set(size, await sharp(tile).resize(size, size).png().toBuffer());
    console.log(`  ✓ ${size}x${size}`);
  }
  return out;
}

/** `iconutil` exists only on macOS; elsewhere the 512px PNG is copied under the name. */
function writeIcns(): void {
  const target = join(BUILD_DIR, 'icon.icns');
  const fallback = () => {
    copyFileSync(join(BUILD_DIR, 'icon.png'), target);
    console.log('  ⚠ Not a real .icns — copied the PNG (iconutil is macOS-only)');
  };

  if (process.platform !== 'darwin') {
    fallback();
    return;
  }

  try {
    const iconset = join(TEMP_DIR, 'icon.iconset');
    mkdirSync(iconset, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      copyFileSync(join(TEMP_DIR, `icon-${size}.png`), join(iconset, `icon_${size}x${size}.png`));
      if (size * 2 <= 1024) {
        copyFileSync(
          join(TEMP_DIR, `icon-${size * 2}.png`),
          join(iconset, `icon_${size}x${size}@2x.png`)
        );
      }
    }
    execSync(`iconutil -c icns "${iconset}" -o "${target}"`, { stdio: 'pipe' });
    console.log('  ✓ build/icon.icns');
  } catch {
    fallback();
  }
}

await generateIcons();
