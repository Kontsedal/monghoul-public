/**
 * Stands up and tears down a scene's world: MongoDB, the sidecar in a temp data dir, one shared
 * Vite server, Chromium and the page. `bun run video` records it; `scene:shot` passes
 * `record: false` for a still. The arrange runs over tRPC before the browser opens, so the first
 * frame is the starting state.
 *
 * The window is the video, at device scale 1 and no zoom. Playwright's recorder never scales a
 * frame up, so a 2x master lands in the corner of a black canvas; CSS `zoom` breaks every
 * component that measures itself, such as ECharts. A scene with `captureScale: 2` records through
 * `screencast.ts` instead, which writes the device's own pixels.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { type Sidecar, startSidecar } from '../appSidecar';
import { isUp, killTree } from '../browser/storybookHarness';
import { type ArrangeClient, createArrangeClient } from './arrange';
import { cursorInitScript } from './cursor';
import { Human } from './human';
import { Rng } from './random';
import type { AnyScene, StageServer } from './scene';
import { type Screencast, scaleArgs, startScreencast } from './screencast';

export const VITE_PORT = 5273;

/**
 * Where each server lives. Only the two MongoDB servers start here: the other demo servers need
 * `bun run demo:up`, which seeds them, so the stage stops with that command instead.
 */
type ServerPlace =
  | { kind: 'mongo'; port: number; compose: string; service?: string }
  | { kind: 'demo'; port: number }
  | { kind: 'file' };

const SERVERS: Record<StageServer, ServerPlace> = {
  demo: { kind: 'mongo', port: 27099, compose: 'docker/docker-compose.demo.yml' },
  replica: {
    kind: 'mongo',
    port: 27022,
    compose: 'docker/docker-compose.test.yml',
    service: 'mongodb-replica'
  },
  postgresql: { kind: 'demo', port: 54099 },
  clickhouse: { kind: 'demo', port: 58099 },
  redis: { kind: 'demo', port: 56399 },
  sqlite: { kind: 'file' }
};

export type StageOptions = {
  scene: AnyScene;
  seed: number;
  /** Where Playwright writes the raw recording. Required when `record` is true. */
  videoDir?: string;
  headed: boolean;
  log: (message: string) => void;
  /** Record a video. Defaults to true. A still drops the recorder and the drawn cursor. */
  record?: boolean;
  /**
   * Device pixel ratio for a still, default 1. Ignored when recording: the recorder never scales
   * a frame up. Site stills use 2, as `shots-sync.mjs` expects.
   */
  scale?: number;
};

export type Stage = {
  page: Page;
  human: Human;
  trpc: ArrangeClient;
  state: never;
  /** Milliseconds recorded before the app was ready; the encoder trims them. */
  preRollMs: number;
  /** Close the context, which finalizes the video, and return the file. */
  finish(): Promise<string>;
  /** Stop everything this stage owns. Safe to call twice. */
  teardown(): Promise<void>;
};

let viteProcess: ChildProcess | null = null;

export async function ensureVite(log: (message: string) => void): Promise<void> {
  // A server already on the port is an orphan and is killed, not adopted: adopted, `stopVite()`
  // would leak it, and two Vites sharing `node_modules/.vite` take each other down.
  if (await isUp(`http://localhost:${VITE_PORT}/`)) {
    log(`vite: killing an orphan on ${VITE_PORT}`);
    killPort(VITE_PORT);
    await new Promise((r) => setTimeout(r, 600));
  }
  log(`vite: starting on ${VITE_PORT}…`);
  viteProcess = spawn(
    process.platform === 'win32' ? 'bunx.exe' : 'bunx',
    ['vite', '--config', 'vite.video.config.ts', '--port', String(VITE_PORT), '--strictPort'],
    { stdio: 'ignore', shell: process.platform === 'win32', detached: process.platform !== 'win32' }
  );
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await isUp(`http://localhost:${VITE_PORT}/`)) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`vite did not come up on ${VITE_PORT} within 180s`);
}

export function stopVite(): void {
  if (viteProcess) killTree(viteProcess);
  viteProcess = null;
  // By port as well: `killTree` misses a server this process did not start.
  killPort(VITE_PORT);
}

/** Kill whatever listens on a port, with its children. Quiet: nothing listening is normal. */
function killPort(port: number): void {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
      const pids = new Set(
        out
          .split(/\r?\n/)
          .filter((line) => line.includes(`:${port}`) && line.includes('LISTENING'))
          .map((line) => line.trim().split(/\s+/).pop())
          .filter((pid): pid is string => Boolean(pid) && pid !== '0')
      );
      for (const pid of pids) {
        execFileSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' });
      }
      return;
    }
    const out = execFileSync('lsof', ['-ti', `:${port}`], { encoding: 'utf8' });
    for (const pid of out.split(/\s+/).filter(Boolean)) {
      execFileSync('kill', ['-9', pid], { stdio: 'ignore' });
    }
  } catch {
    // Nothing listening, or no permission. Either way the recording can go on.
  }
}

function portAnswers(port: number, timeoutMs = 1200): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function ensureServer(target: StageServer, log: (message: string) => void): Promise<void> {
  const place = SERVERS[target];
  if (place.kind === 'file') return;
  if (place.kind === 'demo') {
    if (await portAnswers(place.port)) {
      log(`server: ${target} demo answering on ${place.port}`);
      return;
    }
    throw new Error(
      `nothing answers on ${place.port}, the ${target} demo server. ` +
        'Start the demo servers with `bun run demo:up`, which also seeds them.'
    );
  }
  const { port, compose, service } = place;
  if (await portAnswers(port)) {
    log(`mongo: ${target} already answering on ${port}`);
    return;
  }
  log(`mongo: starting ${service ?? target} from ${compose}…`);
  const args = ['compose', '-f', compose, 'up', '-d', '--wait', ...(service ? [service] : [])];
  try {
    execFileSync('docker', args, { stdio: 'inherit' });
  } catch (error) {
    throw new Error(
      `could not start the ${target} MongoDB (docker ${args.join(' ')}).\n` +
        `Start it yourself and re-run — for the demo instance that is \`bun run demo:up\`, ` +
        `which also seeds it.\n${(error as Error).message}`
    );
  }
  if (!(await portAnswers(port, 4000))) {
    throw new Error(`${target} MongoDB reported ready but nothing answers on ${port}`);
  }
}

/**
 * Interface zoom at document start, so no frame records unzoomed. CSS `zoom` changes layout,
 * where `transform` would crop. Guarded, because the first blank document has no
 * `documentElement`, and a console error would look like the app's.
 */
function zoomInitScript(zoom: number): string {
  if (zoom === 1) return '';
  return `(() => {
    const apply = () => {
      const root = document.documentElement;
      if (!root) return false;
      const style = document.createElement('style');
      style.textContent = ':root { zoom: ${zoom}; }';
      root.appendChild(style);
      return true;
    };
    if (!apply()) document.addEventListener('DOMContentLoaded', apply, { once: true });
  })();`;
}

/** Stands the stage up. If a step fails, what the steps before it started or changed is undone. */
export async function openStage(options: StageOptions): Promise<Stage> {
  const undo: (() => unknown)[] = [];
  try {
    return await raiseStage(options, undo);
  } catch (error) {
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch (undoError) {
        options.log(`  ! could not undo a step: ${(undoError as Error).message}`);
      }
    }
    throw error;
  }
}

async function raiseStage(options: StageOptions, undo: (() => unknown)[]): Promise<Stage> {
  const { scene, seed, videoDir, headed, log, record = true, scale = 1 } = options;
  const width = scene.viewport?.width ?? 1280;
  const height = scene.viewport?.height ?? 800;
  const zoom = scene.zoom ?? 1;
  // A window on the desktop has borders, so its page is not the scene's size: it records at 1x.
  const captureScale = record && !headed ? (scene.captureScale ?? 1) : 1;

  // Checked before anything boots, so a bad call fails before Mongo and the sidecar start.
  const recording =
    record && videoDir !== undefined ? { dir: videoDir, size: { width, height } } : undefined;
  if (record && !recording) {
    throw new Error('openStage was asked to record, so it needs a videoDir to write into');
  }

  for (const server of [scene.server, ...(scene.alsoServers ?? [])]) {
    await ensureServer(server, log);
  }

  log('sidecar: booting…');
  const sidecar: Sidecar = await startSidecar();
  undo.push(() => sidecar.stop());
  log(`sidecar: ${sidecar.port}`);

  const trpc = createArrangeClient(sidecar.port, sidecar.token);

  // Settings no recording wants, set before the scene's arrange so it can override them: tips,
  // telemetry, and a theme that follows the host.
  await trpc.uiState.setTipsEnabled.mutate({ enabled: false });
  await trpc.uiState.setTelemetryEnabled.mutate({ enabled: false });
  await trpc.themes.setActive.mutate(scene.theme ?? 'monghoul-dark');

  log('arrange…');
  const state = await scene.arrange({ trpc, sidecar });
  undo.push(() => scene.cleanup?.(state));

  await ensureVite(log);

  const browser: Browser = await chromium.launch({
    headless: !headed,
    args: [
      '--force-color-profile=srgb',
      // A headless window that thinks it is hidden throttles rAF, and a stalled animation drops
      // frames.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
      ...(captureScale > 1 ? scaleArgs({ width, height }, captureScale) : [])
    ]
  });

  undo.push(() => browser.close());

  let recordingStartedAt = Date.now();
  const context: BrowserContext = await browser.newContext({
    // The screencast needs the window's own size and scale: an emulated one records at 1x.
    viewport: captureScale > 1 ? null : { width, height },
    ...(record ? {} : { deviceScaleFactor: scale }),
    colorScheme: scene.colorScheme ?? 'dark',
    /*
     * Pinned locale and time zone, so a take does not show the recording machine's language and
     * the date presets pick the same day whenever it runs.
     */
    locale: 'en-US',
    timezoneId: 'UTC',
    // Never 'reduce': the transitions are the product.
    reducedMotion: 'no-preference',
    ...(recording && captureScale === 1 ? { recordVideo: recording } : {})
  });
  // The cursor overlay undoes the zoom, so both get the same number.
  await context.addInitScript(zoomInitScript(zoom));
  if (record) await context.addInitScript(cursorInitScript(zoom));

  const page = await context.newPage();
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300));
  });
  page.on('pageerror', (error) => consoleErrors.push(`[throw] ${error.message.slice(0, 300)}`));

  const url =
    `http://localhost:${VITE_PORT}/?port=${sidecar.port}` +
    `&token=${encodeURIComponent(sidecar.token)}`;
  let screencast: Screencast | undefined;
  if (videoDir !== undefined && captureScale > 1) {
    screencast = await startScreencast(page, {
      dir: videoDir,
      width,
      height,
      scale: captureScale,
      fps: 60
    });
    recordingStartedAt = Date.now();
  }
  await page.goto(url);

  // Painted, settled and fonts loaded, as `storybook-shot.ts` waits: a fallback font must not
  // record.
  await page.waitForSelector('[data-testid="sidebar-content"]', { timeout: 60_000 });
  await page.waitForFunction('document.fonts.status === "loaded"', undefined, {
    timeout: 20_000
  });
  await page.waitForTimeout(scene.settleMs ?? 900);

  const human = new Human(page, new Rng(seed), { log, pace: scene.pace, size: { width, height } });
  const preRollMs = Date.now() - recordingStartedAt;

  let torn = false;
  const teardown = async (): Promise<void> => {
    if (torn) return;
    torn = true;
    await browser.close().catch(() => {});
    await sidecar.stop().catch(() => {});
    if (consoleErrors.length > 0) {
      log(`  ! ${consoleErrors.length} console error(s) during the take:`);
      for (const error of consoleErrors.slice(0, 8)) log(`      ${error}`);
    }
  };

  return {
    page,
    human,
    trpc,
    state,
    preRollMs,
    finish: async () => {
      if (screencast) {
        try {
          return await screencast.stop();
        } finally {
          await teardown();
        }
      }
      const video = page.video();
      if (!video) {
        throw new Error('the context recorded no video. This stage was opened with record: false.');
      }
      // Closing the context finalizes the file; closing the page is not enough.
      await context.close();
      const path = await video.path();
      await teardown();
      return path;
    },
    teardown
  };
}
