/**
 * A minimum-viable Chrome DevTools Protocol client, over Bun's built-in WebSocket.
 *
 * ## Why hand-rolled rather than Playwright or Puppeteer
 *
 * The one thing this file serves is "render a Storybook story and hand me a PNG", and the layout
 * check's measurements. Playwright is a ~300 MB devDependency plus a browser download, and on a
 * machine that already has a Chromium (Edge ships with Windows, and every CI image has one) the
 * whole cost buys nothing this file does not do in 150 lines. `Page.captureScreenshot` is one CDP
 * command; the rest of this file is the plumbing to send it.
 *
 * The trade is real: no auto-waiting, no selector engine, no cross-browser story. `bun run video`
 * (`scripts/video/record-video.ts`) drives the real app, forty clicks and several hundred keystrokes a
 * take, each aimed at an element that has to exist first, so it uses Playwright. The line for the
 * next tool that needs a browser: capture and measure over CDP, drive over Playwright. See
 * `.wiki/decisions/playwright-drives-the-video-harness.md`.
 *
 * ## The flattened session
 *
 * `/json/version` gives the BROWSER-level socket. A browser target cannot run `Page.*`, so we
 * `Target.createTarget` a page and `Target.attachToTarget({flatten: true})` to it. Flattened mode
 * multiplexes the page's session over the same socket, tagged by `sessionId`, which is why there
 * is exactly one WebSocket here and every page command carries a session id.
 */

/** One in-flight `send()`, waiting for the reply carrying its id. */
type Pending = {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

export type CdpEvent = { method: string; params: Record<string, unknown>; sessionId?: string };

/** A capture rectangle in CSS pixels. `scale` is the device pixel ratio the master is written at. */
export type ScreenshotClip = {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
};

export class CdpClient {
  private socket: WebSocket;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(event: CdpEvent) => void>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.socket.addEventListener('message', (event) => this.onMessage(String(event.data)));
  }

  /** Connect to a browser-level or page-level debugger socket. */
  static async connect(webSocketDebuggerUrl: string): Promise<CdpClient> {
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP socket failed to open')), {
        once: true
      });
    });
    return new CdpClient(socket);
  }

  private onMessage(raw: string): void {
    const message = JSON.parse(raw) as {
      id?: number;
      result?: Record<string, unknown>;
      error?: { message: string };
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    };

    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result ?? {});
      return;
    }

    if (message.method) {
      const event: CdpEvent = {
        method: message.method,
        params: message.params ?? {},
        ...(message.sessionId ? { sessionId: message.sessionId } : {})
      };
      for (const listener of this.listeners) listener(event);
    }
  }

  /** Subscribe to protocol events. Returns an unsubscribe. */
  on(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Send one command. `sessionId` targets a flattened page session. */
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<T> {
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload['sessionId'] = sessionId;
    this.socket.send(JSON.stringify(payload));
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (result) => resolve(result as T),
        reject
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

/**
 * A page in the browser, with the handful of operations a screenshot needs.
 *
 * `deviceScaleFactor` is an emulation override rather than a window size, so a 2× shot is a real
 * 2× raster of the same layout — resizing the window instead would change what the media queries
 * see and shoot a different UI.
 */
export class CdpPage {
  // Spelled out rather than declared as constructor parameter properties: `erasableSyntaxOnly`
  // forbids those, since they are the one class syntax that emits code rather than erasing.
  private client: CdpClient;
  private sessionId: string;
  private targetId: string;

  constructor(client: CdpClient, sessionId: string, targetId: string) {
    this.client = client;
    this.sessionId = sessionId;
    this.targetId = targetId;
  }

  static async open(client: CdpClient): Promise<CdpPage> {
    const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank'
    });
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true
    });
    const page = new CdpPage(client, sessionId, targetId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    // A capture must not depend on the machine it was taken on. Chrome on Windows ignores the `TZ`
    // variable, and the theme editor's first draft follows the system's colour scheme.
    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'dark' }]
    });
    return page;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) {
    return this.client.send<T>(method, params, this.sessionId);
  }

  /** Subscribe to this page's events only — the socket also carries the browser's. */
  onEvent(listener: (event: CdpEvent) => void): () => void {
    return this.client.on((event) => {
      if (event.sessionId === this.sessionId) listener(event);
    });
  }

  async setViewport(width: number, height: number, deviceScaleFactor: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: false
    });
  }

  /**
   * Navigate, and wait for `load` — but do NOT fail on it.
   *
   * A cold Vite dev server can take well over half a minute to serve a story's first page while
   * it optimizes dependencies, and treating that as an error throws away a shot for a reason that
   * has nothing to do with the story. The `load` event is a convenience here, not the contract:
   * the caller's own readiness gates decide whether the page is usable, and they fail with a
   * message that says which gate.
   */
  async navigate(url: string): Promise<void> {
    const loaded = this.waitForEvent('Page.loadEventFired', 120_000).catch(() => undefined);
    await this.send('Page.navigate', { url });
    await loaded;
  }

  /**
   * Evaluate an expression in the page and return its value.
   *
   * `awaitPromise` so an expression may be async, and `returnByValue` so the result crosses the
   * protocol as JSON rather than a remote object handle we would then have to unwrap.
   */
  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send<{
      result: { value?: T };
      exceptionDetails?: { exception?: { description?: string } };
    }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? 'evaluate threw');
    }
    return result.value as T;
  }

  /** Poll an expression until it is truthy, or throw once `timeoutMs` has passed. */
  async waitFor(expression: string, timeoutMs: number, label: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await this.evaluate<boolean>(`Boolean(${expression})`)) return;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * The viewport as a PNG, or `clip` of it.
   *
   * `clip` is in CSS pixels. Its `scale` MULTIPLIES the viewport's device pixel ratio rather than
   * replacing it, so a page emulated at DPR 2 with `clip.scale` 2 writes a 4x master. Leave
   * `scale` at 1 to keep the DPR the viewport already asked for.
   */
  async screenshot(clip?: ScreenshotClip): Promise<Uint8Array> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      ...(clip ? { clip } : {})
    });
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  }

  /**
   * The border box of the first element matching `selector`, in CSS pixels, grown by `pad`.
   *
   * Returns null when nothing matches, so the caller can say which story and which selector rather
   * than fail inside a screenshot call. The box is clamped to the viewport: a clip that runs off
   * the page captures transparent pixels, and a transparent margin down one side of a screenshot
   * is harder to spot than a missing one.
   */
  async elementBox(selector: string, pad = 0): Promise<ScreenshotClip | null> {
    return this.evaluate<ScreenshotClip | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const pad = ${Number(pad)};
      const x = Math.max(0, r.left - pad);
      const y = Math.max(0, r.top - pad);
      return {
        x, y,
        width: Math.min(window.innerWidth, r.right + pad) - x,
        height: Math.min(window.innerHeight, r.bottom + pad) - y
      };
    })()`);
  }

  async close(): Promise<void> {
    await this.client.send('Target.closeTarget', { targetId: this.targetId });
  }

  private waitForEvent(method: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`timed out waiting for ${method}`));
      }, timeoutMs);
      const off = this.client.on((event) => {
        if (event.method !== method || event.sessionId !== this.sessionId) return;
        clearTimeout(timer);
        off();
        resolve();
      });
    });
  }
}
