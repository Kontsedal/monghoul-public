/**
 * Photograph the real app, after driving it to the state worth photographing.
 *
 * ```
 * bun run scene:shot --list                      # the worlds and the declared stills
 * bun run scene:shot                             # the workspace, as it opens
 * bun run scene:shot --probe                     # the same, and print every visible testid
 * bun run scene:shot workspace \
 *   --do 'click:[data-testid="sidebar-settings"]' --do 'wait:400' \
 *   --clip '[data-testid="settings-drawer"]' --clip-pad 12 \
 *   --expect-visible '[data-testid="modal-tab-bar"]' \
 *   --out tmp_img/settings.png
 * bun run scene:shot --all                       # every declared still
 * bun run scene:shot --keep-pointer --do 'hover:…'  # a still whose subject IS a hover state
 * bun run scene:shot hero-film-postgresql \
 *   --at 'review the draft@1200' \
 *   --box 'dialog=[role="dialog"]' --out tmp_img/review.png   # a video scene, mid-act
 * ```
 *
 * `--at <beat>@<ms>` runs a video scene's act and shoots that many ms after the beat; the act and
 * its cleanup then finish. `--box name=selector` writes boxes in CSS px to JSON beside the PNG,
 * for the site's callouts; `--testid-boxes` adds every visible test id.
 *
 * This is the video harness with the recorder off: it drives the real app, for states behind an
 * interaction or where the data is the claim; `bun run shot` stays the cheap Storybook path.
 * Playwright drives (`.wiki/decisions/playwright-drives-the-video-harness.md`). Import and export
 * stop at the native file dialog, and the app's zoom is dead here: use `--viewport`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { warnOnStaleCaptureVersion } from '../lib/capturedVersion';
import { printVisibleTestIds } from '../lib/video/probe';
import type { AnyScene } from '../lib/video/scene';
import { SCENES } from '../lib/video/scenes';
import { openStage, type Stage, stopVite } from '../lib/video/stage';
import type { AnySceneStill } from '../lib/video/still';
import { stillAsScene } from '../lib/video/still';
import { STILLS } from '../lib/video/stills';

type Options = {
  /** World ids: a declared still, or a video scene borrowed for its `arrange`. */
  ids: string[];
  all: boolean;
  list: boolean;
  probe: boolean;
  headed: boolean;
  out: string;
  theme: string | undefined;
  viewport: { width: number; height: number } | undefined;
  scale: number;
  settle: number;
  clip: string | undefined;
  clipPad: number;
  actions: string[];
  keepPointer: boolean;
  expectVisible: string[];
  expectHidden: string[];
  seed: number;
  /** Run the scene's act, and take the picture this long after it names this beat. */
  at: { label: string; ms: number } | undefined;
  /** Boxes to write beside the picture, by name. */
  boxes: { name: string; selector: string }[];
  /** Also write the box of every visible `data-testid`. */
  testIdBoxes: boolean;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    ids: [],
    all: false,
    list: false,
    probe: false,
    headed: false,
    out: 'out/scene-shots',
    theme: undefined,
    viewport: undefined,
    // 2, matching `bun run shot`, because `shots-sync.mjs` hard-codes a 2x master and a still
    // that feeds the site has to arrive at the same size as the stories beside it.
    scale: 2,
    settle: 400,
    clip: undefined,
    clipPad: 0,
    actions: [],
    keepPointer: false,
    expectVisible: [],
    expectHidden: [],
    // Only reaches `Human`, which a still does not use. Fixed so nothing here is random.
    seed: 1,
    at: undefined,
    boxes: [],
    testIdBoxes: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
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
      case '--probe':
        options.probe = true;
        break;
      case '--headed':
        options.headed = true;
        break;
      case '--out':
        options.out = next();
        break;
      case '--theme':
        options.theme = next();
        break;
      case '--viewport':
        options.viewport = parseViewport(next());
        break;
      case '--scale':
        options.scale = Number(next());
        break;
      case '--settle':
        options.settle = Number(next());
        break;
      case '--clip':
        options.clip = next();
        break;
      case '--clip-pad':
        options.clipPad = Number(next());
        break;
      case '--do':
        options.actions.push(next());
        break;
      case '--keep-pointer':
        options.keepPointer = true;
        break;
      case '--expect-visible':
        options.expectVisible.push(next());
        break;
      case '--expect-hidden':
        options.expectHidden.push(next());
        break;
      case '--at': {
        // The last `@`, because a beat label is prose and the delay is always a number.
        const value = next();
        const at = value.lastIndexOf('@');
        const ms = at === -1 ? 0 : Number(value.slice(at + 1));
        if (Number.isNaN(ms)) throw new Error(`--at wants <beat label>@<ms>. Got "${value}"`);
        options.at = { label: at === -1 ? value : value.slice(0, at), ms };
        break;
      }
      case '--testid-boxes':
        options.testIdBoxes = true;
        break;
      case '--box': {
        const value = next();
        const at = value.indexOf('=');
        if (at < 1) throw new Error(`--box wants <name>=<selector>. Got "${value}"`);
        options.boxes.push({ name: value.slice(0, at), selector: value.slice(at + 1) });
        break;
      }
      default:
        if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
        options.ids.push(arg);
    }
  }
  return options;
}

function parseViewport(value: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) throw new Error(`--viewport wants WxH, for example 1280x800. Got "${value}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

/** The default world. Every ad-hoc capture starts from a workspace unless one is named. */
const DEFAULT_WORLD = 'workspace';

type World = {
  id: string;
  scene: AnyScene;
  /** Only a declared still has one. A borrowed video scene is arranged and then left alone. */
  still: AnySceneStill | undefined;
  borrowed: boolean;
};

function findWorld(id: string): World {
  const still = STILLS.find((candidate) => candidate.id === id);
  if (still) return { id, scene: stillAsScene(still), still, borrowed: false };

  /* A video scene, for its `arrange` only; `act` is not run, which the console says. */
  const scene = SCENES.find((candidate) => candidate.id === id);
  if (scene) return { id, scene, still: undefined, borrowed: true };

  throw new Error(
    `no world called "${id}".\n` +
      `  stills: ${STILLS.map((s) => s.id).join(', ')}\n` +
      `  scenes: ${SCENES.map((s) => s.id).join(', ')}`
  );
}

/** Apply the flags that override what a world declares. */
function withOverrides(scene: AnyScene, options: Options): AnyScene {
  const overridden = { ...scene };
  if (options.theme !== undefined) {
    overridden.theme = options.theme;
    // Kept in step for the reason `stage.ts` gives: a light theme under a dark colour scheme
    // renders a flash of the wrong palette, and a still can be taken during it.
    overridden.colorScheme = options.theme.includes('light') ? 'light' : 'dark';
  }
  if (options.viewport !== undefined) overridden.viewport = options.viewport;
  return overridden;
}

/**
 * One `--do` step, in `page-shot.mjs`'s vocabulary: `click:`, `dblclick:`, `type:<sel>=<text>`,
 * `press:<key>`, `hover:`, `scrollTo:`, `waitFor:` and `wait:<ms>`.
 */
async function runStep(page: Page, step: string): Promise<void> {
  const [verb, ...rest] = step.split(':');
  const argument = rest.join(':');

  switch (verb) {
    case 'click':
      await page.click(argument);
      break;
    case 'dblclick':
      await page.dblclick(argument);
      break;
    case 'type': {
      const at = argument.indexOf('=');
      if (at === -1) throw new Error(`type needs <selector>=<text>, got "${argument}"`);
      // `type`, not `fill`. The query editor is Monaco and the app listens to keystrokes, so a
      // value set in one event is not the thing being photographed.
      await page.type(argument.slice(0, at), argument.slice(at + 1), { delay: 25 });
      break;
    }
    case 'press':
      await page.keyboard.press(argument);
      break;
    case 'hover':
      await page.hover(argument);
      break;
    case 'scrollTo':
      await page.locator(argument).scrollIntoViewIfNeeded();
      break;
    case 'waitFor':
      await page.waitForSelector(argument, { state: 'visible' });
      break;
    case 'wait':
      await page.waitForTimeout(Number(argument));
      break;
    default:
      throw new Error(
        `unknown action "${verb}". Use click, dblclick, type, press, hover, scrollTo, waitFor ` +
          'or wait.'
      );
  }
}

/**
 * Move the pointer outside the window before the shutter, or a hover popover lands in the still.
 * `--keep-pointer` keeps it, for a still of a hover state.
 */
async function parkPointer(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  await page.mouse.move((viewport?.width ?? 1280) + 20, (viewport?.height ?? 800) + 20);
}

type Clip = { x: number; y: number; width: number; height: number };

/** A box grown by `pad` and clamped to the window, in CSS px; Playwright applies `--scale`. */
async function clipFor(page: Page, selector: string, pad: number): Promise<Clip | null> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) return null;
  const viewport = page.viewportSize();
  const left = Math.max(0, box.x - pad);
  const top = Math.max(0, box.y - pad);
  const right = Math.min(viewport?.width ?? Number.POSITIVE_INFINITY, box.x + box.width + pad);
  const bottom = Math.min(viewport?.height ?? Number.POSITIVE_INFINITY, box.y + box.height + pad);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Run the act, and return `at.ms` after it names `at.label`, with the act still running. */
async function actUntil(
  world: World,
  stage: Stage,
  at: { label: string; ms: number }
): Promise<{ acting: Promise<void> }> {
  if (!world.borrowed) throw new Error(`--at runs a video scene's act, and ${world.id} is a still`);
  const human = stage.human;
  const beat = human.beat.bind(human);
  let reached: () => void = () => {};
  const atBeat = new Promise<void>((resolveBeat) => {
    reached = resolveBeat;
  });
  human.beat = (label: string): void => {
    beat(label);
    if (label === at.label) reached();
  };
  const acting = world.scene.act({ a: human, page: stage.page, state: stage.state as never });
  const ended = acting.then(() => {
    throw new Error(`the act ended and never named the beat "${at.label}"`);
  });
  await Promise.race([atBeat, ended]);
  // A failure after the beat surfaces when the caller awaits the act, not as an unhandled rejection.
  ended.catch(() => {});
  await stage.page.waitForTimeout(at.ms);
  // Wrapped, because an awaited promise of a promise flattens to the inner one's value.
  return { acting };
}

/** Each named selector's box, in CSS pixels. A selector that matches nothing is a failure. */
async function boxesFor(
  page: Page,
  wanted: { name: string; selector: string }[],
  failures: string[]
): Promise<Record<string, Clip>> {
  const boxes: Record<string, Clip> = {};
  for (const { name, selector } of wanted) {
    const box = await page.locator(selector).first().boundingBox();
    if (box) boxes[name] = box;
    else failures.push(`--box ${name} matched nothing: ${selector}`);
  }
  return boxes;
}

/**
 * The box of every visible test id; the expression crosses as text, since scripts have no DOM
 * types.
 */
async function visibleTestIdBoxes(page: Page): Promise<Record<string, Clip>> {
  return page.evaluate<Record<string, Clip>>(
    `(() => {
      const boxes = {};
      for (const element of document.querySelectorAll('[data-testid]')) {
        const id = element.getAttribute('data-testid');
        const box = element.getBoundingClientRect();
        if (!id || id in boxes || box.width === 0 || box.height === 0) continue;
        boxes[id] = { x: box.x, y: box.y, width: box.width, height: box.height };
      }
      return boxes;
    })()`
  );
}

/** Where this world's picture goes. `--out` is a file when it names one, a directory otherwise. */
function outputPath(options: Options, id: string): string {
  return options.out.endsWith('.png')
    ? resolve(options.out)
    : resolve(join(options.out, `${id}.png`));
}

async function capture(world: World, options: Options): Promise<string[]> {
  const failures: string[] = [];
  const log = (message: string): void => console.log(message);
  const scene = withOverrides(world.scene, options);

  console.log(`\n── ${world.id}${world.borrowed ? ' (video scene, arranged only)' : ''}`);

  const stage = await openStage({
    scene,
    seed: options.seed,
    headed: options.headed,
    record: false,
    scale: options.scale,
    log
  });

  // The act of a video scene, when `--at` asks for a moment inside it. It runs on after the shutter.
  let acting: Promise<void> | undefined;

  try {
    if (world.still?.pose) await world.still.pose({ page: stage.page, state: stage.state });
    if (options.at) acting = (await actUntil(world, stage, options.at)).acting;
    for (const step of options.actions) await runStep(stage.page, step);
    const keep = options.keepPointer || world.still?.keepPointer || options.at !== undefined;
    if (!keep) await parkPointer(stage.page);
    // After the park, so a popover the pointer was holding open has time to go.
    await stage.page.waitForTimeout(options.settle);

    if (options.probe) await printVisibleTestIds(stage.page);

    /* Assertions before the shutter, so a failure still leaves the picture to inspect. */
    for (const selector of options.expectVisible) {
      if (!(await stage.page.locator(selector).first().isVisible())) {
        failures.push(`expected visible: ${selector}`);
      }
    }
    for (const selector of options.expectHidden) {
      if (await stage.page.locator(selector).first().isVisible()) {
        failures.push(`expected hidden: ${selector}`);
      }
    }

    const wanted = options.clip ?? world.still?.clip?.selector;
    const pad = options.clip ? options.clipPad : (world.still?.clip?.pad ?? 0);
    let clip: Clip | null = null;
    if (wanted !== undefined) {
      clip = await clipFor(stage.page, wanted, pad);
      if (!clip) failures.push(`--clip matched nothing: ${wanted}`);
    }

    const path = outputPath(options, world.id);
    mkdirSync(dirname(path), { recursive: true });
    // The boxes are read just before the shutter, because under `--at` the act keeps moving.
    const boxes = await boxesFor(stage.page, options.boxes, failures);
    const testids = options.testIdBoxes ? await visibleTestIdBoxes(stage.page) : undefined;
    const png = await stage.page.screenshot({ path, ...(clip ? { clip } : {}) });
    if (options.boxes.length > 0 || testids) {
      const viewport = stage.page.viewportSize();
      const json = { viewport, scale: options.scale, clip, boxes, testids };
      writeFileSync(path.replace(/\.png$/, '.json'), `${JSON.stringify(json, null, 2)}\n`);
    }
    if (acting) {
      // The rest of the act, then the scene's cleanup, so the data ends where a recording leaves it.
      await acting;
      if (scene.cleanup) await scene.cleanup(stage.state as never);
    }

    const size = clip
      ? `${Math.round(clip.width)}x${Math.round(clip.height)}`
      : `${scene.viewport?.width ?? 1280}x${scene.viewport?.height ?? 800}`;
    console.log(`   ${path} (${size} @${options.scale}x, ${(png.length / 1024).toFixed(0)} KB)`);
  } catch (error) {
    /* On failure, show what was on screen. */
    const firstLine = (error as Error).message.split(/\r?\n/)[0] ?? '';
    console.log(`   FAILED: ${firstLine}`);
    const path = outputPath(options, `${world.id}-failure`);
    mkdirSync(dirname(path), { recursive: true });
    await stage.page.screenshot({ path }).catch(() => {});
    console.log(`   failure screenshot: ${path}`);
    await printVisibleTestIds(stage.page).catch(() => {});
    failures.push(firstLine);
  } finally {
    await stage.teardown();
  }

  return failures;
}

function printList(): void {
  // At least two spaces after the longest id: `monghoul.com › scripts/shots-check.mjs` reads an id
  // as the word before two spaces, so a fixed 20 dropped any id of 20 characters or more.
  const width = Math.max(20, ...[...STILLS, ...SCENES].map((entry) => entry.id.length + 1));
  console.log('\nStills, each with its own world and pose:\n');
  for (const still of STILLS) {
    console.log(`  ${still.id.padEnd(width)} ${still.description}`);
    console.log(`  ${''.padEnd(width)} server: ${still.server}`);
  }
  console.log('\nVideo scenes, borrowable for their arrange (their act is not run):\n');
  for (const scene of SCENES) {
    console.log(`  ${scene.id.padEnd(width)} ${scene.description}`);
  }
  console.log('\n  bun run scene:shot [world] [--do STEP]… [--clip SEL] [--out PATH] [--probe]');
  console.log('  bun run scene:shot --all\n');
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.list) {
    printList();
    return;
  }

  const ids = options.all ? STILLS.map((still) => still.id) : options.ids;
  const worlds = (ids.length > 0 ? ids : [DEFAULT_WORLD]).map(findWorld);

  if (worlds.length > 1 && options.out.endsWith('.png')) {
    throw new Error(`--out names one file but ${worlds.length} worlds were asked for`);
  }
  if (worlds.length > 1 && options.actions.length > 0) {
    throw new Error('--do drives one world. Name a single world, or drop the steps.');
  }

  // Before anything boots, because the fix is a bump and a bump means capturing again.
  warnOnStaleCaptureVersion();

  const failures: string[] = [];
  try {
    for (const world of worlds) {
      for (const failure of await capture(world, options)) {
        failures.push(`${world.id}: ${failure}`);
      }
    }
  } finally {
    stopVite();
  }

  if (failures.length > 0) {
    console.log(`\n${failures.length} failure(s):`);
    for (const failure of failures) console.log(`  ${failure}`);
    process.exitCode = 1;
  }
  console.log('');
}

await main();
