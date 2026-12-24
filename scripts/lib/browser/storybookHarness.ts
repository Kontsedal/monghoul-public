/**
 * Driving Storybook over CDP for `storybook-shot.ts`, `layout-check.ts` and `visual-check.ts`:
 * find and start a browser, find or start Storybook, read the index, and wait for a story to be
 * on screen.
 *
 * Several runs can share one machine, from this clone or another. So each run starts its own
 * browser on a debug port the browser picks, with a profile folder of its own, and attaches to no
 * browser it did not start. A Storybook already on the default port is used only when it serves
 * this checkout; else the run starts its own on a free port.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient, type CdpPage } from './cdp';

/** The checkout this harness belongs to. */
export const CHECKOUT_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

/** Where `bun run storybook` serves, and where a run looks first. */
export const DEFAULT_STORYBOOK_URL = 'http://localhost:6006';

/** The start of every profile folder a run makes in the temp folder. */
export const PROFILE_PREFIX = 'monghoul-shot-';

export async function isUp(url: string): Promise<boolean> {
  try {
    // Generous, because the FIRST `/index.json` is where Storybook indexes every story file —
    // a short timeout here reads a running server as absent and starts a second one.
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function waitForJson<T>(url: string, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      // One read took 15 to 27 s on a quiet machine: Storybook builds the index on request.
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.ok) return (await response.json()) as T;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label} (${url})`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Edge first on Windows, since it ships there; `MONGHOUL_BROWSER` overrides. */
export function findBrowser(): string {
  const fromEnv = process.env['MONGHOUL_BROWSER'];
  if (fromEnv) {
    if (!existsSync(fromEnv))
      throw new Error(`MONGHOUL_BROWSER is set but ${fromEnv} is not there`);
    return fromEnv;
  }

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          join(process.env['LOCALAPPDATA'] ?? '', 'Google\\Chrome\\Application\\chrome.exe')
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge'
          ];

  const found = candidates.find((path) => path && existsSync(path));
  if (!found) {
    throw new Error(
      `no Chromium found. Looked in:\n  ${candidates.filter(Boolean).join('\n  ')}\nSet MONGHOUL_BROWSER to one.`
    );
  }
  return found;
}

export type Killable = { kill: () => void };

/**
 * Kill a process and its children: on Windows `child.kill()` leaves the real Storybook server
 * holding the port. `taskkill /T` on Windows, a process-group signal elsewhere.
 */
export function killTree(child: { pid?: number; kill: (signal?: NodeJS.Signals) => void }): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      // Waited for: a caller that exits right after this call would leave the tree running.
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 10_000
      });
      return;
    } catch {
      // fall through to the plain kill below
    }
  }
  try {
    process.kill(-pid);
  } catch {
    child.kill();
  }
}

/** A port nothing listens on now, which the system chose. */
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? done(port) : fail(new Error('no free port'))));
    });
  });
}

/** A new, empty profile folder of this process: `monghoul-shot-<pid>-<random>` in `parent`. */
export function newProfileFolder(parent = tmpdir()): Promise<string> {
  return mkdtemp(join(parent, `${PROFILE_PREFIX}${process.pid}-`));
}

/**
 * The port and the browser path in a `DevToolsActivePort` file, which Chromium writes into its
 * profile folder once its debugger listens. Null for any other text.
 */
export function parseActivePort(text: string): { port: number; path: string } | null {
  const [portLine, pathLine] = text.split(/\r?\n/);
  const port = Number(portLine);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (!pathLine || !/^\/devtools\/browser\/[\w-]+$/.test(pathLine)) return null;
  return { port, path: pathLine };
}

/** Waits for the browser to write its debug port into `profile`; fails when it exits first. */
async function activePortOf(
  profile: string,
  exited: Promise<unknown>,
  timeoutMs: number
): Promise<{ port: number; path: string }> {
  let gone = false;
  void exited.then(() => {
    gone = true;
  });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const active = parseActivePort(text);
    if (active) return active;
    if (gone) throw new Error('the browser exited before it opened its debugger');
    if (Date.now() > deadline) throw new Error('timed out waiting for the browser debugger');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Settles when `child` exits, or could not start. */
function exitOf(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      done();
      return;
    }
    child.once('exit', () => done());
    child.once('error', () => done());
  });
}

/** Removes a profile folder; the browser's last writes can hold it for a moment on Windows. */
export async function removeProfile(profile: string): Promise<void> {
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
    () => {}
  );
}

/**
 * The work a run must undo when it is interrupted: a Ctrl+C or a kill skips every `finally`.
 * Each entry kills a child of this run and removes its folder, synchronously.
 */
const onInterrupt = new Set<() => void>();
let interruptHooked = false;

function undoOnInterrupt(undo: () => void): () => void {
  onInterrupt.add(undo);
  if (!interruptHooked) {
    interruptHooked = true;
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        for (const each of onInterrupt) each();
        process.exit(130);
      });
    }
  }
  return () => onInterrupt.delete(undo);
}

export type Browser = {
  client: CdpClient;
  /** The debug port the browser chose. */
  port: number;
  /** The run's own profile folder; `stop` removes it. */
  profile: string;
  /** Closes the client, ends the browser and removes its profile folder. */
  stop: () => Promise<void>;
};

/**
 * Starts a headless browser of this run's own. It picks its debug port (`0`), and its profile
 * folder is new, so another run's browser can be neither reached nor stopped from here. The port
 * comes from the `DevToolsActivePort` file the browser writes into that folder, and the debugger
 * must answer with the same browser path, so the run attaches to no browser it did not start.
 * A failure on the way stops the browser and removes the folder.
 */
export async function launchBrowser(): Promise<Browser> {
  const binary = findBrowser();
  const profile = await newProfileFolder();
  const child = spawn(
    binary,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      // Grey text smoothing only. Chrome draws a popover's text with coloured edges or without them,
      // depending on when its layer settles, so the same scene could give two pictures.
      '--disable-lcd-text',
      /* A pinned locale, so stills do not show the capturing machine's language. */
      '--lang=en-US',
      // A headless window still throttles its rAF loop when it believes it is hidden, which
      // stalls anything animating into place — Monaco's first paint included.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      'about:blank'
    ],
    // `detached` off Windows so the child leads its own process group and `killTree` can signal
    // the whole group; on Windows `taskkill /T` does the walking instead.
    {
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      // `CdpPage.open` pins the time zone, because Chrome on Windows ignores `TZ`.
      env: { ...process.env, LANG: 'en_US.UTF-8' }
    }
  );

  const exited = exitOf(child);
  const end = async () => {
    killTree(child);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    await removeProfile(profile);
  };
  const forget = undoOnInterrupt(() => {
    killTree(child);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // The temp folder keeps it; nothing reads it again.
    }
  });
  let client: CdpClient | undefined;
  try {
    const active = await activePortOf(profile, exited, 20_000);
    const version = await waitForJson<{ webSocketDebuggerUrl: string }>(
      `http://127.0.0.1:${active.port}/json/version`,
      20_000,
      'the browser to expose its debugger'
    );
    if (new URL(version.webSocketDebuggerUrl).pathname !== active.path) {
      throw new Error(
        `the debugger on ${active.port} is not the browser this run started. Nothing was shot.`
      );
    }
    client = await CdpClient.connect(version.webSocketDebuggerUrl);
    const connected = client;
    return {
      client: connected,
      port: active.port,
      profile,
      stop: async () => {
        connected.close();
        await end();
        forget();
      }
    };
  } catch (error) {
    client?.close();
    await end();
    forget();
    throw error;
  }
}

export type StoryEntry = { id: string; title: string; name: string; type?: string };

export async function fetchIndex(url: string): Promise<StoryEntry[]> {
  const index = await waitForJson<{ entries: Record<string, StoryEntry> }>(
    `${url}/index.json`,
    180_000,
    'the Storybook index'
  );
  return Object.values(index.entries).filter((entry) => entry.type !== 'docs');
}

/**
 * Whether the Storybook at `url` serves the checkout at `root`. The run writes a file with a
 * random text under `root/out/` and asks the server for it: Storybook's Vite dev server serves the
 * files of its own checkout, so only that checkout's server answers with the text. A static build
 * and another clone's server answer 404. The file is removed after.
 */
export async function servesCheckout(url: string, root = CHECKOUT_ROOT): Promise<boolean> {
  const folder = join(root, 'out');
  const name = `storybook-owner-${process.pid}-${randomUUID()}.txt`;
  const nonce = randomUUID();
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), nonce);
  try {
    const response = await fetch(`${url}/out/${name}`, { signal: AbortSignal.timeout(20_000) });
    return response.ok && (await response.text()).trim() === nonce;
  } catch {
    return false;
  } finally {
    await rm(join(folder, name), { force: true });
  }
}

/** Starts this checkout's Storybook on `port`, and fails when the port is taken. */
export async function startStorybook(
  port: number,
  env: Record<string, string> = {}
): Promise<Killable> {
  const url = `http://localhost:${port}`;
  console.log(`Starting this checkout's Storybook on ${url} (this takes a while)…`);
  const child = spawn(
    process.platform === 'win32' ? 'bunx.exe' : 'bunx',
    ['storybook', 'dev', '-p', String(port), '--exact-port', '--ci', '--quiet'],
    {
      cwd: CHECKOUT_ROOT,
      stdio: 'ignore',
      shell: process.platform === 'win32',
      detached: process.platform !== 'win32',
      env: { ...process.env, ...env }
    }
  );
  const forget = undoOnInterrupt(() => killTree(child));
  const kill = () => {
    killTree(child);
    forget();
  };
  try {
    await waitForJson(`${url}/index.json`, 180_000, 'Storybook to come up');
    // Another process could take the port between the choice and the start.
    if (!(await servesCheckout(url))) {
      throw new Error(`the Storybook on ${url} is not the one this run started`);
    }
  } catch (error) {
    kill();
    throw error;
  }
  return { kill };
}

/**
 * The Storybook a run shoots: its URL, and a `kill` when the run started it. With an explicit
 * `--url` the run uses that server as it is, or starts one there when nothing answers. With none,
 * it uses the server on the default port only when that server serves this checkout. Else it
 * starts its own on a free port, so it never shoots another clone's stories.
 */
export async function openStorybook(
  explicitUrl: string | undefined
): Promise<{ url: string; kill: (() => void) | null }> {
  if (explicitUrl !== undefined) {
    if (await isUp(`${explicitUrl}/index.json`)) {
      console.log(`Using the Storybook on ${explicitUrl}, as --url asks.`);
      return { url: explicitUrl, kill: null };
    }
    const port = Number(new URL(explicitUrl).port || '6006');
    const own = await startStorybook(port);
    return { url: explicitUrl, kill: own.kill };
  }
  const url = DEFAULT_STORYBOOK_URL;
  if (await isUp(`${url}/index.json`)) {
    if (await servesCheckout(url)) return { url, kill: null };
    console.log(`The Storybook on ${url} serves another checkout or a static build.`);
  }
  const port = await freePort();
  const own = await startStorybook(port);
  return { url: `http://localhost:${port}`, kill: own.kill };
}

/**
 * Wait by Storybook's body class, since the root already holds its loader, and by
 * `__SCENE_READY__ !== false`. True when Storybook showed its error panel.
 */
export async function waitForStory(page: CdpPage, timeoutMs = 30_000): Promise<boolean> {
  await page.waitFor(
    `/sb-show-(main|errordisplay|nopreview)/.test(document.body?.className ?? '')`,
    timeoutMs,
    'the preview to leave its loading screen'
  );
  const threw = await page.evaluate<boolean>(
    `document.body.classList.contains('sb-show-errordisplay')`
  );
  await page.waitFor(
    `document.querySelector('#storybook-root')?.childElementCount > 0 ||
     document.body.classList.contains('sb-show-errordisplay')`,
    timeoutMs,
    'the story to mount'
  );
  await page.waitFor(
    'window.__SCENE_READY__ !== false',
    timeoutMs,
    'the scene to finish its steps'
  );
  await page.evaluate('document.fonts.ready');
  await waitForLazyViews(page);
  return threw;
}

/** A soft wait for lazily loaded tab views, so a loading state can still be shot. */
async function waitForLazyViews(page: CdpPage): Promise<void> {
  try {
    await page.waitFor(
      `!document.querySelector('#storybook-root .loader-container')`,
      LAZY_VIEW_TIMEOUT,
      'a lazily loaded tab view'
    );
  } catch {
    // A deliberate loading-state story. Photograph it as it is.
  }
}

/** Long enough for a lazy chunk over a warm dev server, short enough not to stall a full run. */
const LAZY_VIEW_TIMEOUT = 5_000;

/** The story's URL, with `globals` only when a theme was asked for. */
export function storyUrl(base: string, id: string, theme?: string): string {
  return (
    `${base}/iframe.html?viewMode=story&id=${encodeURIComponent(id)}` +
    (theme ? `&globals=theme:${encodeURIComponent(theme)}` : '')
  );
}
