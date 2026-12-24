/**
 * Screenshot Storybook stories from the command line.
 *
 * ```
 * bun run shot --list                        # what is in the index
 * bun run shot 'Workspace/Default'           # one story, by title/name
 * bun run shot 'Query Tab/*'                 # a glob over title/name
 * bun run shot --all --theme monghoul-light  # everything, in another theme
 * bun run shot 'Sidebar/*' --clip '[data-testid="sidebar-content"]' --clip-pad 12
 * ```
 *
 *
 * Screenshots Storybook stories for agents and reviewers who cannot click through the app. It
 * drives a Chromium over CDP (`scripts/lib/browser/cdp.ts`), starting Storybook if it is not serving. It
 * waits for the root, `window.__SCENE_READY__`, fonts and a settle delay, and reports console
 * errors.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type CdpClient, CdpPage, type ScreenshotClip } from '../lib/browser/cdp';
import {
  fetchIndex,
  launchBrowser,
  openStorybook,
  type StoryEntry,
  storyUrl,
  waitForStory
} from '../lib/browser/storybookHarness';
import { warnOnStaleCaptureVersion } from '../lib/capturedVersion';

type Options = {
  selectors: string[];
  all: boolean;
  list: boolean;
  out: string;
  /** Unset means "whatever the story asks for" — see the note on the URL below. */
  theme: string | undefined;
  width: number;
  height: number;
  scale: number;
  settle: number;
  /**
   * The Storybook's URL. Empty until the run finds or starts this checkout's Storybook, unless
   * `--url` names one.
   */
  url: string;
  /** A selector whose border box becomes the picture, so the crop follows the layout. */
  clip: string | undefined;
  /** CSS pixels of margin kept around the `--clip` element, on all four sides. */
  clipPad: number;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    selectors: [],
    all: false,
    list: false,
    out: 'out/shots',
    theme: undefined,
    width: 1600,
    height: 1000,
    scale: 2,
    settle: 900,
    url: '',
    clip: undefined,
    clipPad: 0
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case '--all':
        options.all = true;
        break;
      case '--list':
        options.list = true;
        break;
      case '--out':
        options.out = next();
        break;
      case '--theme':
        options.theme = next();
        break;
      case '--width':
        options.width = Number(next());
        break;
      case '--height':
        options.height = Number(next());
        break;
      case '--scale':
        options.scale = Number(next());
        break;
      case '--settle':
        options.settle = Number(next());
        break;
      case '--url':
        options.url = next().replace(/\/$/, '');
        break;
      case '--clip':
        options.clip = next();
        break;
      case '--clip-pad':
        options.clipPad = Number(next());
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
        options.selectors.push(arg);
    }
  }
  return options;
}

/** `Title/Name`, a bare story id, or either with `*` wildcards. */
function matchesSelector(entry: StoryEntry, selector: string): boolean {
  const pattern = new RegExp(
    `^${selector
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i'
  );
  return pattern.test(`${entry.title}/${entry.name}`) || pattern.test(entry.id);
}

function fileNameFor(entry: StoryEntry, theme: string | undefined): string {
  return theme ? `${entry.id}.${theme}.png` : `${entry.id}.png`;
}

async function shoot(client: CdpClient, options: Options, entry: StoryEntry): Promise<string[]> {
  const errors: string[] = [];
  /* A fresh page per story: one reused page grows until a navigation silently stalls. */
  const page = await CdpPage.open(client);
  await page.setViewport(options.width, options.height, options.scale);
  const off = collectConsoleErrors(page, errors);

  const url = storyUrl(options.url, entry.id, options.theme);

  try {
    await page.navigate(url);
    // A story that failed to render puts Storybook's own error panel on screen. Shooting it is
    // useless and silently passing is worse, so say so and let the caller see the PNG anyway.
    if (await waitForStory(page)) {
      errors.push('Storybook rendered its error panel — the story threw');
    }
    await new Promise((r) => setTimeout(r, options.settle));

    // Crop from the full window: a smaller viewport would lay the app out differently.
    let clip: ScreenshotClip | null = null;
    if (options.clip) {
      clip = await page.elementBox(options.clip, options.clipPad);
      if (!clip) {
        errors.push(`--clip matched nothing: ${options.clip}`);
      } else {
        // 1, not options.scale. setViewport already emulates the device pixel ratio, and clip.scale
        // multiplies it, so passing the scale again writes a 4x master for a 2x request.
        clip.scale = 1;
      }
    }

    const png = await page.screenshot(clip ?? undefined);
    const file = resolve(options.out, fileNameFor(entry, options.theme));
    await writeFile(file, png);
    console.log(`  ${entry.title}/${entry.name} → ${file}`);
  } finally {
    off();
    await page.close();
  }
  return errors;
}

/** Console errors and exceptions per story, so the report names which one logged. */
function collectConsoleErrors(page: CdpPage, sink: string[]): () => void {
  void page.send('Log.enable');
  const off = page.onEvent((event) => {
    if (event.method === 'Runtime.consoleAPICalled' && event.params['type'] === 'error') {
      const args = (event.params['args'] as { value?: unknown; description?: string }[]) ?? [];
      sink.push(args.map((a) => String(a.description ?? a.value ?? '')).join(' '));
    }
    if (event.method === 'Runtime.exceptionThrown') {
      const details = event.params['exceptionDetails'] as { text?: string } | undefined;
      sink.push(details?.text ?? 'uncaught exception');
    }
    if (event.method === 'Log.entryAdded') {
      const entry = event.params['entry'] as { level?: string; text?: string; url?: string };
      // Report the URL, and skip Storybook's own favicon 404.
      if (entry.level === 'error' && !entry.url?.endsWith('/favicon.ico')) {
        sink.push([entry.text ?? 'log error', entry.url].filter(Boolean).join(' — '));
      }
    }
  });
  return off;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  // Before Storybook boots, because the fix is a bump and a bump means shooting again.
  if (!options.list) warnOnStaleCaptureVersion();
  const storybook = await openStorybook(options.url || undefined);
  options.url = storybook.url;

  try {
    const entries = (await fetchIndex(storybook.url)).sort((a, b) =>
      `${a.title}/${a.name}`.localeCompare(`${b.title}/${b.name}`)
    );

    if (options.list) {
      for (const entry of entries) console.log(`${entry.title}/${entry.name}  [${entry.id}]`);
      return;
    }

    const wanted = options.all
      ? entries
      : entries.filter((entry) => options.selectors.some((s) => matchesSelector(entry, s)));

    if (wanted.length === 0) {
      console.error(
        options.selectors.length === 0
          ? 'Nothing to shoot. Pass a story selector, --all, or --list.'
          : `No story matched: ${options.selectors.join(', ')}`
      );
      process.exitCode = 1;
      return;
    }

    await mkdir(resolve(options.out), { recursive: true });
    const browser = await launchBrowser();
    const failures: string[] = [];

    try {
      console.log(`Shooting ${wanted.length} ${wanted.length === 1 ? 'story' : 'stories'}:`);

      for (const entry of wanted) {
        /* One story's failure does not abort the sweep. */
        let errors: string[];
        try {
          errors = await shoot(browser.client, options, entry);
        } catch (error) {
          errors = [error instanceof Error ? error.message : String(error)];
          console.log(`  ${entry.title}/${entry.name} — FAILED: ${errors[0]}`);
        }
        for (const error of dedupe(errors)) {
          failures.push(`${entry.title}/${entry.name}: ${error}`);
        }
      }
    } finally {
      await browser.stop();
    }

    if (failures.length > 0) {
      console.log(`\n${failures.length} console error(s):`);
      for (const failure of failures) console.log(`  ${failure}`);
      process.exitCode = 1;
    }
  } finally {
    storybook.kill?.();
  }
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
