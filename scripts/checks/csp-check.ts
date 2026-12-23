#!/usr/bin/env bun

/**
 * Checks the webview's Content Security Policy (`lib/browser/cspPolicy.ts`) against the built
 * renderer, with no app window.
 *
 * It serves `out/renderer` at `http://tauri.localhost`, which is the webview's origin on Windows,
 * with the policy as a `Content-Security-Policy` header on the page, as Tauri sends it. The files
 * come from a Playwright route, so no port is opened for them. The page talks to a real sidecar
 * started from source, which runs the same origin check and CORS as in the app. Headless Chromium
 * then walks the journey in `lib/browser/cspJourney.ts`: on a SQLite demo file, a table, the SQL editor
 * and a run, the chart view and its PNG export, a context menu, a command palette search, an
 * import with a picked file, the settings drawer, the AI access set-up, Operation Logs and a
 * custom theme; a detached window; and, when the shared fixtures answer, the aggregation builder
 * with a valid and a broken stage, the Database Map, a PostgreSQL table and the Redis key browser.
 * Every `securitypolicyviolation` event and every console line about the policy fails the run.
 * Then two probes must be blocked: an inline `<script>` and a `fetch` to a foreign origin.
 *
 * What it does not prove: it is Chromium, close to WebView2 but not WKWebView or WebKitGTK. The
 * renderer boots in its browser mode, from `?port=` and `?token=` in the page URL of this
 * throwaway sidecar, so Tauri's IPC is not used; the file dialogs are stubbed after boot.
 *
 * Usage:
 *   bun run build:renderer
 *   bun run csp:check
 *   bun run csp:check -- --channel msedge   # Edge, the engine of WebView2, when Playwright's own
 *                                           # Chromium is not installed
 *
 * Exits 0 when the journey passed with no violation and both probes were blocked.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { type BrowserContext, chromium, type Locator, type Page } from 'playwright';
import { type Sidecar, startSidecar } from '../lib/appSidecar';
import {
  arrangeWorld,
  type CspWorld,
  exportedPng,
  fixtureSteps,
  PROBE_REMOTE_IMAGE,
  probeReleases,
  STEP_MS,
  stubShell
} from '../lib/browser/cspJourney';
import {
  type CspRunResult,
  type CspViolation,
  judgeCspRun,
  serializeCsp,
  WEBVIEW_CSP
} from '../lib/browser/cspPolicy';
import { createArrangeClient } from '../lib/video/arrange';

const ROOT = resolve(import.meta.dir, '..', '..');
const DIST = join(ROOT, 'out', 'renderer');
const ORIGIN = 'http://tauri.localhost';
/** A host that never resolves. The route answers it, so only the policy can stop the probe. */
const FOREIGN = 'https://csp-probe.invalid';
/** The whole run's bound. A run that hangs fails instead. */
const RUN_BOUND_MS = 420_000;

/** `--channel <name>`: a browser installed on the machine, such as `msedge` or `chrome`. */
function channelArg(argv: string[]): string | undefined {
  const at = argv.indexOf('--channel');
  return at === -1 ? undefined : argv[at + 1];
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
};

const test = (id: string) => `[data-testid="${id}"]`;

/** An image of the app's own origin, as a note's relative image reaches one. The build holds none. */
const LOCAL_IMAGE_PATH = '/probe/local.png';
const PNG_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

/** Serves the built renderer at `ORIGIN`, with the policy on each HTML answer, as Tauri does. */
async function serveRenderer(context: BrowserContext, policy: string): Promise<void> {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === LOCAL_IMAGE_PATH) {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'image/png' },
        body: PNG_PIXEL
      });
      return;
    }
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    const file = normalize(join(DIST, relative));
    if (!file.startsWith(DIST + sep) || !existsSync(file)) {
      await route.fulfill({ status: 404, body: 'Not Found' });
      return;
    }
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': type,
        ...(type.startsWith('text/html') ? { 'Content-Security-Policy': policy } : {})
      },
      body: readFileSync(file)
    });
  });
  await context.route(`${FOREIGN}/**`, (route) =>
    route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'x' })
  );
}

/** Records each violation the document sees, from the first script on. */
const COLLECT_VIOLATIONS = `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__cspViolations.push({
      directive: e.effectiveDirective || e.violatedDirective,
      blockedURI: e.blockedURI,
      sourceFile: e.sourceFile,
      sample: e.sample
    });
  });
`;

async function violations(page: Page): Promise<CspViolation[]> {
  return page.evaluate<CspViolation[]>('window.__cspViolations');
}

/**
 * Where a failed step leaves its picture. It is kept after the run. `CSP_CHECK_SHOTS` names the
 * folder, so CI can upload it.
 */
let shotsDir: string | null = process.env['CSP_CHECK_SHOTS'] || null;

/** One journey step: its action and the mark it must reach. A failure keeps a screenshot. */
async function runStep(
  page: Page,
  steps: CspRunResult['steps'],
  name: string,
  action: () => Promise<void>
): Promise<boolean> {
  const started = Date.now();
  try {
    await action();
    steps.push({ name, ok: true, detail: `${Date.now() - started} ms` });
    return true;
  } catch (error) {
    let detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    shotsDir ??= mkdtempSync(join(tmpdir(), 'monghoul-csp-shots-'));
    mkdirSync(shotsDir, { recursive: true });
    const shot = join(shotsDir, `${steps.length + 1}.png`);
    if (
      await page.screenshot({ path: shot }).then(
        () => true,
        () => false
      )
    ) {
      detail += `, screenshot ${shot}`;
    }
    steps.push({ name, ok: false, detail });
    // Close what the failed step left open, so the next step starts from the app.
    for (let i = 0; i < 2; i++) await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
}

async function journey(page: Page, world: CspWorld, steps: CspRunResult['steps']): Promise<void> {
  const step = (name: string, action: () => Promise<void>) => runStep(page, steps, name, action);
  const ok = await step('boot', async () => {
    await page.waitForSelector(test('sidebar-content'), { timeout: 60_000 });
    // Polled from Node: Playwright polls a page function with eval, which the policy refuses.
    const deadline = Date.now() + 20_000;
    while ((await page.evaluate<string>('document.fonts.status')) !== 'loaded') {
      if (Date.now() > deadline) throw new Error('the fonts did not load');
      await page.waitForTimeout(100);
    }
  });
  if (!ok) return;
  await step('open the release notes after an update, through the sidecar', async () => {
    const preview = page.locator('.markdown-preview').filter({ hasText: 'Probe release notes' });
    await preview.waitFor({ timeout: STEP_MS });
    await preview.locator('img[src^="data:image/png"]').waitFor({ timeout: STEP_MS });
    await preview.locator(`img[src=".${LOCAL_IMAGE_PATH}"]`).waitFor({ timeout: STEP_MS });
    if ((await preview.getByText('could not be shown').count()) > 0) {
      throw new Error('an image of the app itself did not draw');
    }
    const placeholder = preview.locator(test('markdown-image-placeholder'));
    await placeholder
      .filter({ hasText: new URL(PROBE_REMOTE_IMAGE).host })
      .waitFor({ timeout: STEP_MS });
  });
  await step(
    'load a remote Markdown image through the sidecar, and say why it failed',
    async () => {
      const placeholder = page.locator(test('markdown-image-placeholder')).filter({
        hasText: new URL(PROBE_REMOTE_IMAGE).host
      });
      await placeholder.getByRole('button', { name: 'Load image' }).click({ timeout: STEP_MS });
      await placeholder
        .getByRole('link', { name: 'Open in browser' })
        .waitFor({ timeout: STEP_MS });
    }
  );
  const table = page.locator(test(`tree-node-${world.sqliteTable}`));
  await step('open a table from the tree', async () => {
    await table.dblclick({ timeout: STEP_MS });
    await page.waitForSelector(test('provider-result-grid'), { timeout: STEP_MS });
  });
  await step('type in the SQL editor and run', async () => {
    const editor = page.locator(`${test('sql-editor')} .view-lines`);
    await editor.click({ timeout: STEP_MS });
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ', { delay: 20 });
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${test('sql-editor')} .monaco-editor`, { timeout: STEP_MS });
    const ran = page.waitForResponse(
      (r) => r.url().includes('/trpc/') && r.request().method() === 'POST' && r.ok(),
      { timeout: STEP_MS }
    );
    await page.keyboard.press('Control+Enter');
    await ran;
    await page.waitForSelector(test('cell name, row 1'), { timeout: STEP_MS });
  });
  await step('open the chart view', async () => {
    await page.click(test('result-view-chart'), { timeout: STEP_MS });
    await page.waitForSelector(`${test('result-chart')} canvas`, { timeout: STEP_MS });
  });
  await step('export the chart as a PNG', async () => {
    // The export is on a saved chart; the view opens on a suggestion.
    await page.click(test('chart-save'), { timeout: STEP_MS });
    await page.waitForSelector(test('chart-display'), { timeout: STEP_MS });
    await page.click('button[title="Export chart as high-resolution PNG"]', { timeout: STEP_MS });
    const deadline = Date.now() + STEP_MS;
    while (!exportedPng(world)) {
      if (Date.now() > deadline) throw new Error('no PNG was written');
      await page.waitForTimeout(100);
    }
  });
  await step('open a context menu', async () => {
    await table.click({ button: 'right', timeout: STEP_MS });
    await page.waitForSelector(test('context-menu'), { timeout: STEP_MS });
    await page.keyboard.press('Escape');
  });
  await step('search the command palette', async () => {
    await page.keyboard.press('Control+k');
    await page.waitForSelector(test('command-palette-input'), { timeout: STEP_MS });
    await page.keyboard.type('products', { delay: 20 });
    await page
      .locator(test('command-palette'))
      .getByText('products')
      .first()
      .waitFor({ timeout: STEP_MS });
    await page.keyboard.press('Escape');
    await page.waitForSelector(test('command-palette'), { state: 'detached', timeout: STEP_MS });
  });
  await step('pick a file to import into a table', async () => {
    await table.click({ button: 'right', timeout: STEP_MS });
    await page
      .locator(test('context-menu'))
      .getByText('Import into Table', { exact: true })
      .click({ timeout: STEP_MS });
    await page.click(test('file-location-browse'), { timeout: STEP_MS });
    // Read in Node: a polled page function would be an eval, which the policy refuses.
    const deadline = Date.now() + STEP_MS;
    const inputs = page.locator('input');
    while (!(await picked(inputs, world.importPath))) {
      if (Date.now() > deadline) throw new Error('the picked file did not reach the form');
      await page.waitForTimeout(100);
    }
    await page.keyboard.press('Escape');
  });
  await step('preview a Database Map as an image', async () => {
    // The SQLite demo's foreign keys draw a map with no scan. The export's preview draws the map's
    // SVG through a `data:` URL, and the PNG draws it on a canvas.
    await page.click(test(`tree-node-${world.sqliteRoot}`), { button: 'right', timeout: STEP_MS });
    await page.click('[data-testid="menu-item-database-map"] button', { timeout: STEP_MS });
    await page.click('button[aria-label="Export"]', { timeout: STEP_MS });
    await page.getByText('Image…', { exact: true }).click({ timeout: STEP_MS });
    const modal = page.locator(test('export-map-image-modal'));
    await modal.locator('img[src^="data:image/svg+xml"]').waitFor({ timeout: STEP_MS });
    await page.keyboard.press('Escape');
  });
  await step('open the settings drawer', async () => {
    await page.click(test('footer-app-info-btn'), { timeout: STEP_MS });
    await page.waitForSelector(test('settings-security'), { timeout: STEP_MS });
    await page.click(test('footer-app-info-btn'), { timeout: STEP_MS });
  });
  await step('open the AI access set-up', async () => {
    await page.click(test('footer-mcp-btn'), { timeout: STEP_MS });
    await page.locator(test('mcp-modal')).first().waitFor({ timeout: STEP_MS });
    await page.keyboard.press('Escape');
  });
  await step('open Operation Logs', async () => {
    await page.click(test('footer-logs-btn'), { timeout: STEP_MS });
    await page.waitForSelector(test('logs-modal'), { timeout: STEP_MS });
    // Escape goes to the focused search field first, so close it by its button.
    await page.locator(test('logs-modal')).getByRole('button', { name: 'Close' }).first().click();
    await page.waitForSelector(test('logs-modal'), { state: 'detached', timeout: STEP_MS });
  });
  await step('make and apply a custom theme', async () => {
    await page.click(test('footer-theme-btn'), { timeout: STEP_MS });
    await page.click(test('theme-customize-btn'), { timeout: STEP_MS });
    await page.waitForSelector(test('theme-editor-panel'), { timeout: STEP_MS });
    await page.click(test('theme-new'), { timeout: STEP_MS });
    await page.click(test('theme-generate'), { timeout: STEP_MS });
    await page.click(test('theme-editor-save'), { timeout: STEP_MS });
    await page.keyboard.press('Escape');
  });
  await fixtureSteps(page, step, steps, world);
  // Late work, such as a worker or a font, has time to start.
  await page.waitForTimeout(1_500);
}

/**
 * The inline-script probe's refusal, as the renderer reports it to the sidecar's log: the line a
 * release rehearsal reads in `app.log`. No line may hold the token.
 */
async function reportedToLog(
  page: Page,
  sidecar: Sidecar,
  steps: CspRunResult['steps']
): Promise<void> {
  await runStep(page, steps, 'report a violation to the app log', async () => {
    const lines = () =>
      sidecar
        .stdout()
        .split('\n')
        .filter((line) => !line.includes('"type":"SERVER_READY"'));
    const deadline = Date.now() + 10_000;
    while (
      !lines().some(
        (line) => line.includes('Content Security Policy violation') && line.includes('inline')
      )
    ) {
      if (Date.now() > deadline) throw new Error('no violation line in the sidecar log');
      await page.waitForTimeout(100);
    }
    if (lines().some((line) => line.includes(sidecar.token))) {
      throw new Error('a log line holds the token');
    }
  });
}

/** Whether one of the inputs shows `value`. */
async function picked(inputs: Locator, value: string): Promise<boolean> {
  for (let at = 0; at < (await inputs.count()); at++) {
    if (
      (await inputs
        .nth(at)
        .inputValue()
        .catch(() => '')) === value
    )
      return true;
  }
  return false;
}

/** A detached window: the same page on the detached route of an open tab, in a second page. */
async function detachedWindow(
  page: Page,
  url: string,
  tabId: string | undefined,
  steps: CspRunResult['steps']
): Promise<CspViolation[]> {
  const second = await page.context().newPage();
  let found: CspViolation[] = [];
  await runStep(second, steps, 'open a detached window', async () => {
    if (!tabId) throw new Error('no open tab to detach');
    await second.goto(`${url}#/detached/${tabId}`);
    await second.waitForSelector('#boot-loader', { state: 'detached', timeout: STEP_MS });
    await second.waitForTimeout(1_500);
    found = await violations(second);
  });
  await second.close();
  return found;
}

/** The two probes the policy must stop, run from the page with the policy in force. */
/**
 * The two probes the policy must stop, run from the page with the policy in force. A string,
 * because the scripts project has no DOM types. A violation event is queued as a task, so the
 * probe waits a moment for it.
 */
const PROBES = `(async () => {
  const script = document.createElement('script');
  script.textContent = 'window.__cspInlineRan = true;';
  document.body.appendChild(script);
  let foreignFetchAnswered = false;
  try {
    await fetch('${FOREIGN}/probe');
    foreignFetchAnswered = true;
  } catch {}
  await new Promise((settle) => setTimeout(settle, 200));
  return { inlineScriptRan: window.__cspInlineRan === true, foreignFetchAnswered };
})()`;

function probes(
  page: Page
): Promise<Pick<CspRunResult, 'inlineScriptRan' | 'foreignFetchAnswered'>> {
  return page.evaluate(PROBES);
}

async function run(channel: string | undefined): Promise<CspRunResult> {
  if (!existsSync(join(DIST, 'index.html'))) {
    throw new Error('out/renderer/index.html is missing. Run `bun run build:renderer` first.');
  }
  const policy = serializeCsp(WEBVIEW_CSP);
  const work = mkdtempSync(join(tmpdir(), 'monghoul-csp-'));
  let sidecar: Sidecar | null = null;
  let releases: ReturnType<typeof Bun.serve> | null = null;
  const browser = await chromium.launch({
    headless: true,
    ...(channel ? { channel } : {}),
    // A routed page has no address, so Chromium counts it as public and refuses its calls to the
    // loopback sidecar. The webview loads its page from the app, which the browser does not do.
    args: ['--disable-features=LocalNetworkAccessChecks']
  });
  try {
    // GitHub's releases API, as the sidecar reads it, served on loopback: the first launch after
    // an update reads its notes from here.
    const localImage = `.${LOCAL_IMAGE_PATH}`;
    releases = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Response.json(probeReleases(localImage))
    });
    // At `info`, so the renderer's violation report reaches the sidecar's log, as in a release.
    sidecar = await startSidecar({
      env: {
        LOG_LEVEL: 'info',
        MONGHOUL_RELEASES_API: `http://127.0.0.1:${releases.port}/releases`
      }
    });
    const trpc = createArrangeClient(sidecar.port, sidecar.token);
    // As the video stage sets them: no tips and no first-run question over the journey.
    await trpc.uiState.setTipsEnabled.mutate({ enabled: false });
    await trpc.uiState.setTelemetryEnabled.mutate({ enabled: false });
    const world = await arrangeWorld(trpc, sidecar, work);

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await serveRenderer(context, policy);
    await context.addInitScript(COLLECT_VIOLATIONS);
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      const text = message.text();
      if (/Content Security Policy|Refused to/i.test(text)) consoleErrors.push(text.slice(0, 300));
    });

    // A failed request to the sidecar, by its path: the query is left out.
    const network: string[] = [];
    const where = (url: string) => {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    };
    page.on('requestfailed', (request) => {
      network.push(`${request.method()} ${where(request.url())}: ${request.failure()?.errorText}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400) {
        network.push(
          `${response.request().method()} ${where(response.url())}: ${response.status()}`
        );
      }
    });

    const steps: CspRunResult['steps'] = [];
    const url = `${ORIGIN}/?port=${sidecar.port}&token=${encodeURIComponent(sidecar.token)}`;
    await stubShell(page, sidecar, world);
    await page.goto(url);
    await journey(page, world, steps);
    const shell = await trpc.workspace.getShell.query();
    const detached = await detachedWindow(page, url, Object.keys(shell.tabMeta)[0], steps);
    const journeyViolations = [...(await violations(page)), ...detached];
    const journeyConsole = [...consoleErrors];

    if (steps.some((s) => !s.ok)) {
      for (const line of [...new Set(network)].slice(0, 20)) console.log(`network: ${line}`);
    }
    const probed = await probes(page);
    await reportedToLog(page, sidecar, steps);
    const after = (await violations(page)).slice(journeyViolations.length - detached.length);
    return {
      steps,
      violations: journeyViolations,
      consoleErrors: journeyConsole,
      ...probed,
      inlineScriptReported: after.some((v) => v.directive.startsWith('script-src')),
      foreignFetchReported: after.some(
        (v) => v.directive === 'connect-src' && v.blockedURI.startsWith(FOREIGN)
      )
    };
  } finally {
    await browser.close().catch(() => {});
    await sidecar?.stop().catch(() => {});
    releases?.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const started = Date.now();
  const bound = setTimeout(() => {
    console.error(`csp:check did not finish in ${RUN_BOUND_MS / 1000} s`);
    process.exit(2);
  }, RUN_BOUND_MS);
  const result = await run(channelArg(process.argv.slice(2)));
  clearTimeout(bound);

  console.log(`Policy: ${serializeCsp(WEBVIEW_CSP)}\n`);
  for (const s of result.steps) {
    console.log(`${s.skipped ? 'skip' : s.ok ? 'ok  ' : 'FAIL'} ${s.name} (${s.detail})`);
  }
  console.log(
    `\ninline <script> blocked: ${!result.inlineScriptRan}, reported: ${result.inlineScriptReported}`
  );
  console.log(
    `fetch to ${FOREIGN} blocked: ${!result.foreignFetchAnswered}, reported: ${result.foreignFetchReported}`
  );
  const problems = judgeCspRun(result);
  console.log(
    `\n${problems.length === 0 ? 'PASS' : 'FAIL'} in ${((Date.now() - started) / 1000).toFixed(1)} s`
  );
  for (const problem of problems) console.log(`  - ${problem}`);
  process.exit(problems.length === 0 ? 0 : 1);
}

await main();
