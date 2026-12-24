/**
 * Take the README's pictures in `assets/` from Storybook scenes.
 *
 * ```
 * bun run readme:shots                      # every picture, into assets/
 * bun run readme:shots hero redis           # some of them, by name
 * bun run readme:shots --out out/readme     # somewhere else, to look at first
 * ```
 *
 * Each picture names a story, a window, a crop and a WebP quality, so the next release takes the
 * same pictures with one command. `packaging/flathub/com.monghoul.app.metainfo.xml` links four of
 * the files by name, so a picture keeps its file name. `engines` and `clickhouse` are for that
 * listing only: the README does not show them.
 *
 * The status bar prints the version, and `package.json` holds the last shipped one until the
 * release bump. So this script starts a Storybook of its own with `MONGHOUL_STAMP_VERSION` set to
 * line 1 of `WORKING_VERSION.txt` (`.storybook/main.ts` reads it), and checks the status bar of
 * every whole-window picture for that version. It never reuses a running Storybook, because that
 * one may stamp another version or serve another clone.
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { type CdpClient, CdpPage, type ScreenshotClip } from '../lib/browser/cdp';
import { waitForCharts } from '../lib/browser/chartReadiness';
import {
  isUp,
  killTree,
  launchBrowser,
  storyUrl,
  waitForJson,
  waitForStory
} from '../lib/browser/storybookHarness';

type Crop =
  /** The whole window. */
  | { kind: 'window' }
  /** The tab panel: right of the sidebar, above the status bar. */
  | { kind: 'panel' }
  /** The border box of an element, with a margin in CSS pixels. */
  | { kind: 'element'; selector: string; pad: number };

type Picture = {
  /** The name on the command line, and the file `assets/<name>.webp`. */
  name: string;
  /** Storybook story id, as `bun run shot --list` prints it in brackets. */
  story: string;
  /** The window in CSS pixels. The app lays itself out against it. */
  viewport: { width: number; height: number };
  crop: Crop;
  /** The width of the written file in pixels. The capture is at scale 2 and is scaled down. */
  width: number;
  /** WebP quality, 0 to 100. */
  quality: number;
};

/** Twice the CSS size, so the scaled-down file keeps sharp text. */
const SCALE = 2;

const PICTURES: Picture[] = [
  {
    name: 'hero',
    story: 'readme--hero',
    viewport: { width: 1760, height: 1100 },
    crop: { kind: 'window' },
    width: 1800,
    quality: 80
  },
  {
    name: 'engines',
    story: 'readme--engines',
    viewport: { width: 1280, height: 800 },
    crop: { kind: 'element', selector: '[role="dialog"]', pad: 0 },
    width: 1200,
    quality: 80
  },
  {
    name: 'pipeline',
    story: 'marketing--pipeline-joined-fields',
    viewport: { width: 1480, height: 560 },
    crop: { kind: 'panel' },
    width: 1400,
    quality: 80
  },
  {
    name: 'explain',
    story: 'query-tab--explain-collection-scan',
    viewport: { width: 1480, height: 860 },
    crop: { kind: 'element', selector: '[data-testid="explain-view"]', pad: 0 },
    width: 1400,
    quality: 80
  },
  {
    name: 'approval',
    story: 'marketing--mcp-approval',
    viewport: { width: 1480, height: 800 },
    crop: { kind: 'element', selector: '[data-testid="mcp-drawer-queue"]', pad: 0 },
    width: 800,
    quality: 80
  },
  {
    name: 'postgresql',
    story: 'tab-views--postgresql-draft-result',
    viewport: { width: 1480, height: 624 },
    crop: { kind: 'panel' },
    width: 1200,
    quality: 80
  },
  {
    name: 'clickhouse',
    story: 'tab-views--clickhouse-draft-plan',
    viewport: { width: 1480, height: 640 },
    crop: { kind: 'panel' },
    width: 1200,
    quality: 80
  },
  {
    name: 'redis',
    story: 'tab-views--redis-key-browser-grouped',
    viewport: { width: 1480, height: 720 },
    crop: { kind: 'panel' },
    width: 1200,
    quality: 80
  }
];

const STORYBOOK_PORT = 6107;
/** The same settle `bun run shot` uses: the last frame of a CSS transition cannot be observed. */
const SETTLE_MS = 900;

type Options = { names: string[]; out: string };

function parseArgs(argv: string[]): Options {
  const options: Options = { names: [], out: 'assets' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--out') {
      const value = argv[++i];
      if (value === undefined) throw new Error('--out needs a value');
      options.out = value;
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown flag ${arg}`);
    } else {
      options.names.push(arg);
    }
  }
  return options;
}

async function workingVersion(): Promise<string> {
  const line = (await readFile(resolve('WORKING_VERSION.txt'), 'utf-8')).split('\n')[0]?.trim();
  if (!line) throw new Error('WORKING_VERSION.txt has no version on line 1');
  return line;
}

/** A Storybook of this clone, stamping `version`, on a port nothing else holds. */
async function startStorybook(version: string): Promise<() => void> {
  const url = `http://localhost:${STORYBOOK_PORT}`;
  if (await isUp(`${url}/index.json`)) {
    throw new Error(
      `something already serves ${url}. Stop it first: this script starts its own Storybook.`
    );
  }
  console.log(`Starting Storybook on ${url}, stamping v${version} (this takes a while)…`);
  const child = spawn(
    process.platform === 'win32' ? 'bunx.exe' : 'bunx',
    ['storybook', 'dev', '-p', String(STORYBOOK_PORT), '--ci', '--quiet'],
    {
      stdio: 'ignore',
      shell: process.platform === 'win32',
      detached: process.platform !== 'win32',
      env: { ...process.env, MONGHOUL_STAMP_VERSION: version }
    }
  );
  const stop = () => killTree(child);
  try {
    await waitForJson(`${url}/index.json`, 180_000, 'Storybook to come up');
  } catch (error) {
    stop();
    throw error;
  }
  return stop;
}

/** The tab panel's box: from the tab strip's left edge to the window's right, above the footer. */
async function panelBox(page: CdpPage): Promise<ScreenshotClip | null> {
  return page.evaluate<ScreenshotClip | null>(`(() => {
    const bar = document.querySelector('[data-testid="tab-bar"]');
    const footer = document.querySelector('footer');
    if (!bar || !footer) return null;
    const x = bar.getBoundingClientRect().left;
    return { x, y: 0, width: window.innerWidth - x, height: footer.getBoundingClientRect().top };
  })()`);
}

async function clipFor(page: CdpPage, crop: Crop): Promise<ScreenshotClip | undefined> {
  if (crop.kind === 'window') return undefined;
  const box =
    crop.kind === 'panel' ? await panelBox(page) : await page.elementBox(crop.selector, crop.pad);
  if (!box) throw new Error(`the crop matched nothing (${JSON.stringify(crop)})`);
  // 1, because the viewport already emulates the scale and `clip.scale` multiplies it.
  return { ...box, scale: 1 };
}

async function take(
  client: CdpClient,
  picture: Picture,
  version: string,
  url: string
): Promise<Uint8Array> {
  const page = await CdpPage.open(client);
  const errors: string[] = [];
  const off = page.onEvent((event) => {
    if (event.method === 'Runtime.consoleAPICalled' && event.params['type'] === 'error') {
      const args = (event.params['args'] as { value?: unknown; description?: string }[]) ?? [];
      errors.push(args.map((a) => String(a.description ?? a.value ?? '')).join(' '));
    }
    if (event.method === 'Runtime.exceptionThrown') errors.push('uncaught exception');
  });
  try {
    await page.setViewport(picture.viewport.width, picture.viewport.height, SCALE);
    await page.navigate(storyUrl(url, picture.story));
    if (await waitForStory(page)) throw new Error('Storybook rendered its error panel');
    await waitForCharts(page);
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    if (errors.length > 0) throw new Error(`console errors: ${errors.join(' | ')}`);

    // Every scene draws the status bar, cropped or not. Its version must be the one in development.
    const stamped = await page.evaluate<string | null>(
      `document.querySelector('[data-testid="footer-app-version"]')?.textContent ?? null`
    );
    if (stamped !== null && !stamped.includes(version)) {
      throw new Error(`the status bar reads "${stamped}", not v${version}`);
    }
    return await page.screenshot(await clipFor(page, picture.crop));
  } finally {
    off();
    await page.close();
  }
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

const kb = (bytes: number | null) => (bytes === null ? 'none' : `${(bytes / 1024).toFixed(1)} KB`);

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const unknown = options.names.filter((name) => !PICTURES.some((p) => p.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `no picture named ${unknown.join(', ')}. Known: ${PICTURES.map((p) => p.name).join(', ')}`
    );
  }
  const wanted =
    options.names.length === 0 ? PICTURES : PICTURES.filter((p) => options.names.includes(p.name));

  const version = await workingVersion();
  await mkdir(resolve(options.out), { recursive: true });
  const stopStorybook = await startStorybook(version);
  try {
    const browser = await launchBrowser();
    try {
      for (const picture of wanted) {
        const png = await take(
          browser.client,
          picture,
          version,
          `http://localhost:${STORYBOOK_PORT}`
        );
        const path = resolve(join(options.out, `${picture.name}.webp`));
        const before = await sizeOf(path);
        const webp = await sharp(png)
          .resize({ width: picture.width })
          .webp({ quality: picture.quality, effort: 6 })
          .toBuffer();
        await writeFile(path, webp);
        const { height } = await sharp(webp).metadata();
        console.log(
          `  ${picture.name}  ${picture.story}  ${picture.width}x${height}  ${kb(before)} → ${kb(webp.length)}  ${path}`
        );
      }
    } finally {
      await browser.stop();
    }
  } finally {
    stopStorybook();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
