/**
 * Record a scripted demonstration of the real app, as video.
 *
 * ```
 * bun run video --list                 # what can be recorded
 * bun run video hero                   # one scene
 * bun run video --all
 * bun run video hero --headed          # watch it happen in a real window
 * bun run video hero --seed 12345      # reproduce a take exactly
 * bun run video hero --no-encode       # keep the raw recording, skip the delivery files
 * bun run video hero --probe           # print the testids on screen and stop
 * ```
 *
 * ## Why this exists beside `bun run shot`
 *
 * `bun run shot` photographs Storybook: whole-app scenes, a typed mock world, one frame each. It
 * answers "does this look right". It cannot answer "what is it like to use", because a state is
 * not a sequence and a mock is not a database.
 *
 * This runs the product. The real Bun sidecar, real SQLite, a real MongoDB with the demo data in
 * it, the real renderer in a real browser — and a scripted person operating it, recorded. The
 * output is for `monghoul.com`, and it is also the only way to watch a whole flow after changing
 * it without booting the app and clicking there yourself.
 *
 * The two are not a progression and neither replaces the other. A still is still the right tool
 * for "is this panel laid out correctly", and it is thirty times cheaper.
 *
 * ## What it cannot record
 *
 * Import and export. Both reach `@tauri-apps/plugin-dialog` for a native file picker, which has no
 * browser equivalent — the stub returns nothing and the flow stops there. Everything else in the
 * app is reachable.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { warnOnStaleCaptureVersion } from '../lib/capturedVersion';
import { MAX_CAPTION_CHARS, overlongCaptions } from '../lib/video/captions';
import { assertFfmpeg, encode } from '../lib/video/encode';
import { printVisibleTestIds } from '../lib/video/probe';
import type { AnyScene } from '../lib/video/scene';
import { SCENES } from '../lib/video/scenes';
import { openStage, stopVite } from '../lib/video/stage';

type Options = {
  ids: string[];
  all: boolean;
  list: boolean;
  headed: boolean;
  probe: boolean;
  encodeOutput: boolean;
  seed: number;
  outRoot: string;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    ids: [],
    all: false,
    list: false,
    headed: false,
    probe: false,
    encodeOutput: true,
    // A different take every run unless one is asked for. The seed is always printed, so a take
    // that came out well can be pinned afterwards — which is the only order that works, since you
    // cannot know a seed was good until you have watched it.
    seed: Math.floor(Math.random() * 2 ** 31),
    outRoot: 'out/videos'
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
      case '--headed':
        options.headed = true;
        break;
      case '--probe':
        options.probe = true;
        options.headed = true;
        break;
      case '--no-encode':
        options.encodeOutput = false;
        break;
      case '--seed':
        options.seed = Number(next());
        break;
      case '--out':
        options.outRoot = next();
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
        options.ids.push(arg);
    }
  }
  return options;
}

function select(options: Options): AnyScene[] {
  if (options.all) return SCENES;
  if (options.ids.length === 0) return [];
  const chosen: AnyScene[] = [];
  for (const id of options.ids) {
    const scene = SCENES.find((s) => s.id === id);
    if (!scene) {
      throw new Error(`no scene called "${id}". Known: ${SCENES.map((s) => s.id).join(', ')}`);
    }
    chosen.push(scene);
  }
  return chosen;
}

async function record(scene: AnyScene, options: Options): Promise<void> {
  // Before the containers, the sidecar and three minutes of acting: a caption too long for the
  // band wraps out of it and is not visible in the delivered file at all, which is the kind of
  // defect that is only found by watching the very end of a take that cost ten minutes.
  if (scene.captions) {
    const overlong = overlongCaptions(scene.captions);
    if (overlong.length > 0) {
      throw new Error(
        `${scene.id}: ${overlong.length} caption(s) over ${MAX_CAPTION_CHARS} characters — ` +
          `they will not fit the strip.\n  ${overlong.join('\n  ')}`
      );
    }
  }

  const outDir = join(options.outRoot, scene.id);
  const rawDir = join(outDir, 'raw');
  rmSync(rawDir, { recursive: true, force: true });
  mkdirSync(rawDir, { recursive: true });

  const log = (message: string): void => console.log(message);
  console.log(`\n── ${scene.id} ─ ${scene.description}`);
  console.log(`   seed ${options.seed}`);

  const stage = await openStage({
    scene,
    seed: options.seed,
    videoDir: rawDir,
    headed: options.headed,
    log
  });

  // What the scene changed on the demo servers goes back however the take ends.
  const undo = async (): Promise<void> => {
    process.off('SIGINT', interrupted);
    await stage.teardown();
    try {
      await scene.cleanup?.(stage.state);
    } catch (error) {
      console.log(`  ! the scene's cleanup failed: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  };
  const interrupted = (): void => {
    void undo().finally(() => {
      stopVite();
      process.exit(130);
    });
  };
  process.once('SIGINT', interrupted);

  let recorded: string;
  try {
    if (options.probe) {
      await printVisibleTestIds(stage.page);
      console.log(
        '\n  --probe: the app is up and arranged. Ctrl+C when you have finished looking.'
      );
      await stage.page.waitForTimeout(10 * 60 * 1000);
      return;
    }

    const startedAt = Date.now();
    await scene.act({ a: stage.human, page: stage.page, state: stage.state });
    // A recording that cuts on the last click looks truncated. Hold the final state.
    await stage.page.waitForTimeout(1200);
    console.log(`   acted in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    recorded = await stage.finish();
  } catch (error) {
    // A scene fails on a selector, roughly always, and the only useful question is what WAS on
    // screen at that moment. Answering it costs a screenshot and a list, and the alternative is
    // re-running a 40-second take with a console.log in it.
    const shot = join(outDir, 'failure.png');
    await stage.page.screenshot({ path: shot }).catch(() => {});
    const firstLine = (error as Error).message.split(/\r?\n/)[0] ?? '';
    console.log(`\n  FAILED: ${firstLine}`);
    console.log(`  failure screenshot: ${shot}`);
    await printVisibleTestIds(stage.page).catch(() => {});
    throw error;
  } finally {
    await undo();
  }

  if (!options.encodeOutput) {
    console.log(`   raw recording: ${recorded}`);
    return;
  }

  const result = encode({
    recorded,
    outDir,
    id: scene.id,
    beats: stage.human.chapters(),
    preRollMs: stage.preRollMs,
    ...(scene.posterAtSec === undefined ? {} : { posterAtSec: scene.posterAtSec }),
    ...(scene.captions === undefined ? {} : { captions: scene.captions }),
    forFilm: recorded.endsWith('.mp4'),
    log
  });
  rmSync(rawDir, { recursive: true, force: true });
  console.log(
    `   ${result.durationSec.toFixed(1)}s  ${result.width}x${result.height} → ${result.mp4}`
  );
  if (result.captioned) {
    console.log(
      `   ${result.captioned.width}x${result.captioned.height} → ${result.captioned.mp4}`
    );
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.list || (!options.all && options.ids.length === 0)) {
    console.log('\nScenes:\n');
    for (const scene of SCENES) {
      console.log(`  ${scene.id.padEnd(20)} ${scene.description}`);
      console.log(`  ${''.padEnd(20)} server: ${scene.server}`);
    }
    console.log('\n  bun run video <id> [--headed] [--seed N] [--no-encode] [--probe]');
    console.log('  bun run video --all\n');
    return;
  }

  const scenes = select(options);
  // Before the first take, because a take costs 30-90 seconds and a bump invalidates it.
  warnOnStaleCaptureVersion();
  if (options.encodeOutput && !options.probe) assertFfmpeg();

  try {
    for (const scene of scenes) await record(scene, options);
  } finally {
    stopVite();
  }
  console.log('');
}

await main();
