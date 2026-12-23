/**
 * Compare the story catalog against committed pixel baselines.
 *
 * ```
 * bun run visual:check                        # every entry in tests/visual/set.ts
 * bun run visual:check marketing--hero        # one, or any id substring
 * bun run visual:check --accept               # rewrite the baselines from what renders now
 * bun run visual:check --url http://localhost:6006
 * ```
 *
 * ## What it answers
 *
 * `bun run shot` takes a picture and a person looks at it. `bun run layout:check` measures
 * geometry: overflow, a clipped ellipsis, two boxes on top of each other. Between them sits the
 * question neither asks, and it is the one that reaches users: **did the appearance change, and
 * was the change on purpose?** A retoned palette, a border that lost its colour, a shadow that
 * came back, a control that moved four pixels. All of those pass every other gate in this repo.
 * A chart palette is the clearest case: a compensation table keyed on a hue offset can hand one
 * series another's lightness cut and drop it to 2.48:1 in every custom theme, and nothing else
 * measures a rendered chart.
 *
 * ## Why CDP and not Playwright
 *
 * `.wiki/decisions/playwright-drives-the-video-harness.md` draws the line as "capture and measure
 * over CDP, drive over Playwright". This asserts, and it stays on CDP, because the line is about
 * capability and not about assertion. What Playwright brings is auto-waiting, a selector engine
 * and real input dispatch. A pixel comparison needs none of those: it navigates, waits on three
 * gates this repo already wrote, and captures. It shares `storybookHarness.ts` with the two tools
 * beside it, so a change to a readiness gate fixes all three at once.
 *
 * The determinism matters more than the driver. A baseline has to be reproducible, and the
 * Storybook mock world is the only world here that is: no query latency, no server stats, no
 * document order from a live MongoDB. `bun run scene:shot` photographs the real product and is
 * deliberately NOT a gate for that reason.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  DEFAULT_TOLERANCE,
  masksFor,
  SCALE,
  VIEWPORT,
  VISUAL_SET,
  type VisualEntry
} from '../../tests/visual/set';
import { type CdpClient, CdpPage } from '../lib/browser/cdp';
import { waitForCharts } from '../lib/browser/chartReadiness';
import { comparePixels, decodePng, drawDiff } from '../lib/browser/pixelDiff';
import {
  fetchIndex,
  launchBrowser,
  openStorybook,
  type StoryEntry,
  storyUrl,
  waitForStory
} from '../lib/browser/storybookHarness';

const BASELINE_DIR = 'tests/visual/baselines';
const OUT_DIR = 'out/visual';

type Options = {
  filters: string[];
  accept: boolean;
  /**
   * The Storybook's URL. Empty until the run finds or starts this checkout's Storybook, unless
   * `--url` names one.
   */
  url: string;
  settle: number;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    filters: [],
    accept: false,
    url: '',
    // The same default `bun run shot` uses. The last frame of a CSS transition is not observable
    // from script, so a settle is the only way to be past it.
    settle: 900
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case '--accept':
        options.accept = true;
        break;
      case '--url':
        options.url = next().replace(/\/$/, '');
        break;
      case '--settle':
        options.settle = Number(next());
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
        options.filters.push(arg);
    }
  }
  return options;
}

/**
 * Hide the masked elements, keeping their space.
 *
 * `visibility: hidden` rather than `display: none`, because removing an element reflows everything
 * after it and the baseline would then be a picture of a layout nobody sees. The expression
 * crosses as a string: `tsconfig.scripts.json` has no DOM lib.
 */
async function applyMasks(page: CdpPage, selectors: string[]): Promise<number> {
  return page.evaluate<number>(`(() => {
    let hidden = 0;
    for (const selector of ${JSON.stringify(selectors)}) {
      for (const element of document.querySelectorAll(selector)) {
        element.style.visibility = 'hidden';
        hidden++;
      }
    }
    return hidden;
  })()`);
}

type Capture = { png: Uint8Array; consoleErrors: string[]; storyThrew: boolean; masked: number };

async function capture(client: CdpClient, options: Options, entry: VisualEntry): Promise<Capture> {
  // A fresh page per story, for the reason `storybook-shot.ts` records: one page navigated through
  // a whole run grows until a navigation stops completing, and the run stalls with no error.
  const page = await CdpPage.open(client);
  const consoleErrors: string[] = [];
  const off = page.onEvent((event) => {
    if (event.method === 'Runtime.consoleAPICalled' && event.params['type'] === 'error') {
      const args = (event.params['args'] as { value?: unknown; description?: string }[]) ?? [];
      consoleErrors.push(args.map((a) => String(a.description ?? a.value ?? '')).join(' '));
    }
  });

  try {
    // Per entry, because the app lays itself out against the window and one scene needs a bigger
    // one to draw at all. `tests/visual/set.ts` records which and why.
    const viewport = entry.viewport ?? VIEWPORT;
    await page.setViewport(viewport.width, viewport.height, SCALE);
    await page.navigate(storyUrl(options.url, entry.id));
    const storyThrew = await waitForStory(page);
    await waitForCharts(page);
    await new Promise((r) => setTimeout(r, options.settle));
    const masked = await applyMasks(page, masksFor(entry));
    const png = await page.screenshot();
    return { png, consoleErrors, storyThrew, masked };
  } finally {
    off();
    await page.close();
  }
}

type Verdict = { entry: VisualEntry; line: string; failed: boolean };

async function verdictFor(entry: VisualEntry, png: Uint8Array, accept: boolean): Promise<Verdict> {
  const baselinePath = resolve(join(BASELINE_DIR, `${entry.id}.png`));

  if (accept) {
    mkdirSync(resolve(BASELINE_DIR), { recursive: true });
    await writeFile(baselinePath, png);
    return {
      entry,
      line: `accepted  ${entry.id}  (${(png.length / 1024).toFixed(0)} KB)`,
      failed: false
    };
  }

  if (!existsSync(baselinePath)) {
    return {
      entry,
      // A missing baseline FAILS rather than being written silently. A gate that seeds itself
      // passes the first time it sees a regression.
      line: `NO BASELINE  ${entry.id}  — run \`bun run visual:check --accept ${entry.id}\``,
      failed: true
    };
  }

  const [baseline, actual] = await Promise.all([
    decodePng(await readFile(baselinePath)),
    decodePng(png)
  ]);
  const { result, changedMap } = comparePixels(baseline, actual);

  if (result.kind === 'size-mismatch') {
    return {
      entry,
      line:
        `SIZE  ${entry.id}  baseline ${result.baseline.width}x${result.baseline.height}, ` +
        `now ${result.actual.width}x${result.actual.height} — the window changed, not the pixels`,
      failed: true
    };
  }

  const tolerance = entry.tolerance ?? DEFAULT_TOLERANCE;
  const percent = (result.fraction * 100).toFixed(3);
  if (result.fraction <= tolerance) {
    return { entry, line: `ok        ${entry.id}  (${percent}% changed)`, failed: false };
  }

  mkdirSync(resolve(OUT_DIR), { recursive: true });
  const actualPath = resolve(join(OUT_DIR, `${entry.id}.actual.png`));
  const diffPath = resolve(join(OUT_DIR, `${entry.id}.diff.png`));
  await writeFile(actualPath, png);
  if (changedMap) await writeFile(diffPath, await drawDiff(actual, changedMap));

  return {
    entry,
    line:
      `CHANGED   ${entry.id}  ${percent}% of pixels (${result.changed}), over ` +
      `${(tolerance * 100).toFixed(3)}%\n            ${diffPath}`,
    failed: true
  };
}

/** Baselines on disk that no entry claims. A renamed story leaves one behind. */
function orphanBaselines(): string[] {
  if (!existsSync(resolve(BASELINE_DIR))) return [];
  const claimed = new Set(VISUAL_SET.map((entry) => `${entry.id}.png`));
  return readdirSync(resolve(BASELINE_DIR))
    .filter((name) => name.endsWith('.png'))
    .filter((name) => !claimed.has(name));
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const wanted = options.filters.length
    ? VISUAL_SET.filter((entry) => options.filters.some((f) => entry.id.includes(f)))
    : VISUAL_SET;

  if (wanted.length === 0) {
    console.error(`visual:check: nothing in the set matched ${options.filters.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const storybook = await openStorybook(options.url || undefined);
  options.url = storybook.url;
  const failures: string[] = [];

  try {
    const index = await fetchIndex(storybook.url);
    const byId = new Map<string, StoryEntry>(index.map((entry) => [entry.id, entry]));

    /*
     * A set entry with no story in the index is a FAILURE, not a skip.
     *
     * This is the quiet way a gate stops covering something: a story is renamed, its id changes,
     * and the entry here matches nothing. Skipping it leaves a green run over a scene nobody is
     * checking any more.
     */
    for (const entry of wanted) {
      if (!byId.has(entry.id)) {
        failures.push(`NO STORY  ${entry.id} — renamed or removed. Fix tests/visual/set.ts.`);
      }
    }

    const present = wanted.filter((entry) => byId.has(entry.id));
    const sized = present.filter((entry) => entry.viewport).length;
    console.log(
      `visual:check: ${present.length} ${present.length === 1 ? 'entry' : 'entries'} at ` +
        `${VIEWPORT.width}x${VIEWPORT.height} @${SCALE}x` +
        (sized > 0 ? `, ${sized} at a window of its own\n` : '\n')
    );

    const browser = await launchBrowser();
    try {
      for (const entry of present) {
        let captured: Capture;
        try {
          captured = await capture(browser.client, options, entry);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.log(`FAILED    ${entry.id}  ${message}`);
          failures.push(`${entry.id}: ${message}`);
          continue;
        }

        if (captured.storyThrew) {
          console.log(`THREW     ${entry.id}  — Storybook rendered its error panel`);
          failures.push(`${entry.id}: the story threw`);
          continue;
        }

        /*
         * A mask that matched nothing is a FAILURE, and it fails before the comparison.
         *
         * This is how a baseline quietly becomes wrong: the version stamp's selector stops
         * matching, nothing masks it, and the accepted baseline now carries a string that changes
         * on the next release. The run would be green today and red for every entry at once later,
         * with no clue which change did it. It also catches the other case, which is a Storybook
         * dev server holding the port and serving a module graph from before the attribute
         * existed. `storybookHarness.ts` records what that costs.
         */
        // A component scene with no mask of its own has nothing to mask (`VisualEntry.component`).
        if (captured.masked === 0 && masksFor(entry).length > 0) {
          console.log(`NO MASK   ${entry.id}  — masksFor() matched nothing. Stale Storybook?`);
          failures.push(`${entry.id}: no mask matched`);
          continue;
        }

        const verdict = await verdictFor(entry, captured.png, options.accept);
        console.log(verdict.line);
        if (verdict.failed) failures.push(verdict.line.split('\n')[0] ?? entry.id);

        // Printed, not failed. A console error is worth seeing and it is not what this gate is
        // for; `bun run shot` is the tool that fails on one.
        for (const error of [...new Set(captured.consoleErrors)].slice(0, 3)) {
          if (error) console.log(`            console: ${error.slice(0, 160)}`);
        }
      }
    } finally {
      await browser.stop();
    }
  } finally {
    storybook.kill?.();
  }

  const orphans = orphanBaselines();
  if (orphans.length > 0 && options.filters.length === 0) {
    console.log(`\n${orphans.length} baseline(s) no entry claims:`);
    for (const name of orphans) console.log(`  ${name}`);
    failures.push(`${orphans.length} orphan baseline(s)`);
  }

  if (failures.length > 0) {
    console.log(`\n${failures.length} finding(s).`);
    if (!options.accept) {
      console.log('If a change was intended, look at the diff, then re-accept that entry:');
      console.log('  bun run visual:check --accept <id>');
    }
    process.exitCode = 1;
    return;
  }
  console.log('\nvisual:check: no unintended appearance change');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
