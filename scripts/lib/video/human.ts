/**
 * Makes a recording look like a person using the app: the pointer travels an eased curve, keys
 * arrive at log-normal intervals, and `read` pauses let the viewer follow. Playwright's `mouse`
 * cannot report its position, so the class tracks it. `beat(label)` timestamps feed
 * `chapters.json` for later edits.
 */
import type { Locator, Page } from 'playwright';
import type { Rng } from './random';

/** A thing that can be pointed at: a CSS selector, a Playwright locator, or a raw point. */
export type Target = string | Locator | { x: number; y: number };

export type ClickOptions = {
  /** Right-click opens the app's own context menus, which are DOM, so they record. */
  button?: 'left' | 'right';
  /** Click twice at a human interval. */
  double?: boolean;
  /** Extra dwell before pressing. */
  dwellMs?: number;
};

export type TypeOptions = {
  /**
   * Median keystroke interval in ms, default 120. Under about 90 ms reads as a paste: a viewer
   * reads the code as it appears.
   */
  medianMs?: number;
  /**
   * Chance per character of a backspaced wrong key. Zero in the code editor, where a stray
   * character can open a completion popup that swallows the correction.
   */
  typoRate?: number;
  enter?: boolean;
};

export type BeatMark = { label: string; atMs: number };

const CLICK_JITTER = 0.18; // fraction of the target box a click may land off-centre

/** Adjacent QWERTY keys, so a typo looks like a typo. */
const NEIGHBOURS: Record<string, string> = {
  a: 'sq',
  b: 'vn',
  c: 'xv',
  d: 'sf',
  e: 'wr',
  f: 'dg',
  g: 'fh',
  h: 'gj',
  i: 'uo',
  j: 'hk',
  k: 'jl',
  l: 'k',
  m: 'n',
  n: 'bm',
  o: 'ip',
  p: 'o',
  q: 'wa',
  r: 'et',
  s: 'ad',
  t: 'ry',
  u: 'yi',
  v: 'cb',
  w: 'qe',
  x: 'zc',
  y: 'tu',
  z: 'x'
};

export class Human {
  readonly page: Page;
  private readonly rng: Rng;
  private readonly beats: BeatMark[] = [];
  private readonly startedAt: number;
  private x: number;
  private y: number;
  private readonly log: (message: string) => void;
  private readonly pace: { pointer: number; typing: number };
  /** The page's size. A page with no viewport of its own cannot say it. */
  private readonly size: { width: number; height: number } | null;

  constructor(
    page: Page,
    rng: Rng,
    options: {
      log?: (message: string) => void;
      pace?: { pointer?: number; typing?: number };
      size?: { width: number; height: number };
    } = {}
  ) {
    this.page = page;
    this.rng = rng;
    this.startedAt = Date.now();
    this.log = options.log ?? (() => {});
    this.pace = {
      pointer: options.pace?.pointer ?? 1,
      typing: options.pace?.typing ?? 1
    };
    // Start where a pointer plausibly is, not at 0,0.
    this.size = options.size ?? page.viewportSize();
    this.x = (this.size?.width ?? 1280) * 0.5;
    this.y = (this.size?.height ?? 800) * 0.62;
  }

  chapters(): BeatMark[] {
    return [...this.beats];
  }

  /** Name a moment for `chapters.json`. Also logged, so a failed run shows the step it reached. */
  beat(label: string): void {
    const atMs = Date.now() - this.startedAt;
    this.beats.push({ label, atMs });
    this.log(`  ${(atMs / 1000).toFixed(1)}s  ${label}`);
  }

  async read(ms: number): Promise<void> {
    await this.page.waitForTimeout(Math.round(this.rng.normal(ms, ms * 0.12)));
  }

  private async settle(): Promise<void> {
    await this.page.waitForTimeout(Math.round(this.rng.between(70, 190)));
  }

  /** Aim near the middle, not dead centre: the same exact centre every time reads as a robot. */
  private async pointOf(target: Target): Promise<{ x: number; y: number }> {
    if (typeof target === 'object' && 'x' in target) return target;

    const locator = typeof target === 'string' ? this.page.locator(target).first() : target;
    await this.bringIntoView(locator);
    const box = await locator.boundingBox();
    if (!box) {
      throw new Error(
        `cannot point at ${typeof target === 'string' ? target : 'locator'} — it has no box ` +
          '(hidden, detached, or zero-sized)'
      );
    }
    return {
      x: box.x + box.width * (0.5 + this.rng.between(-CLICK_JITTER, CLICK_JITTER)),
      y: box.y + box.height * (0.5 + this.rng.between(-CLICK_JITTER, CLICK_JITTER))
    };
  }

  /**
   * Scroll a target into view visibly. `scrollIntoView({ behavior: 'smooth' })` scrolls the
   * element's own ancestors, where a wheel would scroll whatever is under the pointer.
   * `scrollIntoViewIfNeeded` follows as a safety net for a refused scroll or late layout.
   */
  private async bringIntoView(locator: Locator): Promise<void> {
    const viewport = this.size;
    const box = viewport ? await locator.boundingBox() : null;

    if (viewport && box) {
      /** How close to an edge still counts as on screen. */
      const MARGIN = 72;
      const centre = box.y + box.height / 2;
      /*
       * Only the vertical axis uses the margin. Horizontally, controls at the right edge are
       * normal: with the margin, a click in the right-edge theme drawer would scroll inside it,
       * land outside and close it.
       */
      const offScreen =
        centre <= MARGIN ||
        centre >= viewport.height - MARGIN ||
        box.x + box.width <= 0 ||
        box.x >= viewport.width;

      if (offScreen) {
        await locator.evaluate((element) =>
          element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
        );
        // Long enough for Chromium's smooth scroll to land; its end is not observable from here.
        await this.page.waitForTimeout(Math.round(this.rng.between(420, 560)));
      }
    }

    await locator.scrollIntoViewIfNeeded();
  }

  /** One scroll as a burst of eased wheel steps, about one per delivered frame. */
  private async wheelBy(deltaX: number, deltaY: number, steps?: number): Promise<void> {
    const distance = Math.max(Math.abs(deltaX), Math.abs(deltaY));
    const count = steps ?? Math.max(8, Math.min(64, Math.round(distance / 14)));
    let sentX = 0;
    let sentY = 0;
    for (let i = 1; i <= count; i++) {
      const progress = easeInOutCubic(i / count);
      const easedX = deltaX * progress;
      const easedY = deltaY * progress;
      const chunkX = easedX - sentX;
      const chunkY = easedY - sentY;
      sentX = easedX;
      sentY = easedY;
      await this.page.mouse.wheel(chunkX, chunkY);
      await this.page.waitForTimeout(Math.round(this.rng.between(14, 26)));
    }
  }

  /**
   * Move along a cubic Bézier with eased velocity and an overshoot on long throws. The bow is
   * proportional to the distance and capped.
   */
  async moveTo(target: Target): Promise<void> {
    const to = await this.pointOf(target);
    const distance = Math.hypot(to.x - this.x, to.y - this.y);
    if (distance < 2) return;

    // Only a long throw overshoots; a short correction would look like a twitch.
    if (distance > 260) {
      const overshoot = this.rng.between(0.03, 0.075);
      await this.glide(
        {
          x: this.x + (to.x - this.x) * (1 + overshoot),
          y: this.y + (to.y - this.y) * (1 + overshoot)
        },
        distance
      );
      await this.page.waitForTimeout(Math.round(this.rng.between(30, 70)));
      await this.glide(to, Math.hypot(to.x - this.x, to.y - this.y));
      return;
    }
    await this.glide(to, distance);
  }

  private async glide(
    to: { x: number; y: number },
    distance: number,
    options: { minDurationMs?: number } = {}
  ): Promise<void> {
    const from = { x: this.x, y: this.y };
    // Roughly Fitts's law.
    const duration =
      Math.max(
        options.minDurationMs ?? 0,
        Math.min(950, Math.max(180, 200 + distance * 0.55)) * this.rng.between(0.85, 1.15)
      ) * this.pace.pointer;
    const steps = Math.max(6, Math.min(90, Math.round(duration / 16)));

    // An asymmetric perpendicular bow on a random side: a symmetric arc reads as an animation.
    const nx = -(to.y - from.y) / (distance || 1);
    const ny = (to.x - from.x) / (distance || 1);
    const bow = Math.min(70, distance * this.rng.between(0.06, 0.16)) * this.rng.pick([1, -1]);
    const c1t = this.rng.between(0.2, 0.4);
    const c2t = this.rng.between(0.6, 0.8);
    const c1 = {
      x: from.x + (to.x - from.x) * c1t + nx * bow,
      y: from.y + (to.y - from.y) * c1t + ny * bow
    };
    const c2 = {
      x: from.x + (to.x - from.x) * c2t + nx * bow * 0.6,
      y: from.y + (to.y - from.y) * c2t + ny * bow * 0.6
    };

    for (let i = 1; i <= steps; i++) {
      const t = easeInOutCubic(i / steps);
      const u = 1 - t;
      const px =
        u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * to.x;
      const py =
        u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * to.y;
      await this.page.mouse.move(px, py);
      this.x = px;
      this.y = py;
      await this.page.waitForTimeout(Math.max(1, Math.round(duration / steps) - 2));
    }
    // Land exactly, so the next path starts from the true position.
    await this.page.mouse.move(to.x, to.y);
    this.x = to.x;
    this.y = to.y;
  }

  async hover(target: Target, dwellMs = 700): Promise<void> {
    await this.moveTo(target);
    await this.read(dwellMs);
  }

  /** Move, dwell, press, hold, release. */
  async click(target: Target, options: ClickOptions = {}): Promise<void> {
    await this.moveTo(target);
    await this.page.waitForTimeout(Math.round(this.rng.between(90, 180) + (options.dwellMs ?? 0)));
    const button = options.button ?? 'left';
    await this.press(button, 1);
    if (options.double) {
      await this.page.waitForTimeout(Math.round(this.rng.between(70, 120)));
      // `clickCount: 2` makes it a double click; with 1 the browser sends two plain clicks and
      // no `dblclick`.
      await this.press(button, 2);
    }
    await this.settle();
  }

  /**
   * Press, glide while held, release: a splitter or a column edge. No overshoot. Deliberately
   * slow, because a short drag at the distance-based speed would last six frames.
   */
  async dragBy(target: Target, dx: number, dy: number): Promise<void> {
    await this.moveTo(target);
    await this.page.waitForTimeout(Math.round(this.rng.between(220, 380)));
    await this.page.mouse.down();
    await this.page.waitForTimeout(Math.round(this.rng.between(110, 200)));
    const to = { x: this.x + dx, y: this.y + dy };
    await this.glide(to, Math.hypot(dx, dy), { minDurationMs: this.rng.between(750, 1000) });
    await this.page.waitForTimeout(Math.round(this.rng.between(260, 420)));
    await this.page.mouse.up();
    await this.settle();
  }

  private async press(button: 'left' | 'right', clickCount: number): Promise<void> {
    await this.page.mouse.down({ button, clickCount });
    await this.page.waitForTimeout(Math.round(this.rng.between(45, 95)));
    await this.page.mouse.up({ button, clickCount });
  }

  /** Type into whatever has focus, one character at a time at uneven intervals. */
  async type(text: string, options: TypeOptions = {}): Promise<void> {
    const median = (options.medianMs ?? 120) * this.pace.typing;
    const typoRate = options.typoRate ?? 0.012;

    for (let i = 0; i < text.length; i++) {
      const char = text[i] as string;

      if (typoRate > 0 && /[a-z]/.test(char) && this.rng.chance(typoRate)) {
        const wrong = this.rng.pick([...(NEIGHBOURS[char] ?? 'x')]);
        await this.page.keyboard.type(wrong);
        // A pause before noticing the typo; an instant correction reads as a machine.
        await this.page.waitForTimeout(Math.round(this.rng.between(180, 420)));
        await this.page.keyboard.press('Backspace');
        await this.page.waitForTimeout(Math.round(this.rng.between(90, 200)));
      }

      await this.page.keyboard.type(char);
      await this.page.waitForTimeout(this.keyDelay(char, median));
    }

    if (options.enter) {
      await this.page.waitForTimeout(Math.round(this.rng.between(180, 420)));
      await this.page.keyboard.press('Enter');
    }
  }

  private keyDelay(char: string, median: number): number {
    let ms = this.rng.logNormal(median, 0.4);
    if (char === ' ') ms *= 1.25; // a word boundary is a breath
    if ('.,;:)}]'.includes(char)) ms *= 1.6; // punctuation costs a reach
    if (char === '\n') ms *= 2.6;
    if (this.rng.chance(0.045)) ms += this.rng.between(220, 620); // a moment's thought
    return Math.round(Math.max(38, Math.min(700, ms)));
  }

  /** A key or chord such as `Control+Enter`, with a pause after it. */
  async key(chord: string): Promise<void> {
    await this.page.keyboard.press(chord);
    await this.settle();
  }

  /**
   * Break the line. `Escape` first: with a suggestion open, Enter would accept it instead of
   * inserting a newline.
   */
  async newline(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await this.page.waitForTimeout(Math.round(this.rng.between(90, 180)));
    await this.page.keyboard.press('Enter');
    await this.page.waitForTimeout(Math.round(this.rng.between(150, 340)));
  }

  /**
   * Check the editor's whole text, for a scene typed in segments around completions. A mismatch
   * throws: the app would run the wrong query perfectly, and the take would ship with it.
   */
  async expectEditor(expected: string): Promise<void> {
    const actual = await this.editorText();
    if (actual === null) {
      // A check that cannot read its subject must not pass.
      throw new Error('could not read the editor — is Monaco mounted?');
    }
    // Whitespace and a trailing semicolon are ignored: the scene usually ran the formatter.
    const substance = (text: string): string => text.replace(/\s+/g, '').replace(/;$/, '');
    if (substance(actual) !== substance(expected)) {
      throw new Error(
        'the editor does not hold what the scene meant to type\n' +
          `      wanted: ${expected.replace(/\s+/g, ' ').trim()}\n` +
          `      got:    ${actual.replace(/\s+/g, ' ').trim()}`
      );
    }
  }

  /**
   * The first query or SQL editor's text from Monaco's rendered `.view-lines`, or null: the app
   * does not put Monaco on `window`. A string expression, because the scripts have no DOM lib.
   */
  private async editorText(): Promise<string | null> {
    return this.page
      .evaluate<string | null>(
        `(() => {
          const editor = document.querySelector(
            '[data-testid="query-editor"], [data-testid="sql-editor"]'
          );
          const lines = editor?.querySelector('.view-lines');
          if (!lines) return null;
          return [...lines.children].map((line) => line.textContent ?? '').join('\\n');
        })()`
      )
      .catch(() => null);
  }

  /**
   * Type into Monaco with typos off, and verify the result: auto-closed brackets are a setting
   * away from breaking. `Escape` at the end dismisses suggestions before a later Enter.
   */
  async typeInEditor(text: string, options: TypeOptions = {}): Promise<void> {
    await this.type(text, { medianMs: 125, ...options, typoRate: options.typoRate ?? 0 });
    await this.page.waitForTimeout(300);
    await this.page.keyboard.press('Escape');

    const actual = await this.editorText();
    if (
      actual !== null &&
      !actual.replace(/\s+/g, ' ').includes(text.trim().replace(/\s+/g, ' '))
    ) {
      this.log(
        `  ! editor content does not contain what was typed — auto-closing probably interfered\n` +
          `      wanted: ${text.trim()}\n      got:    ${actual.trim()}`
      );
    }
  }

  /** Wheel over a target in eased steps; one big wheel event is a jump cut. */
  async scroll(
    target: Target,
    delta: number | { x?: number; y?: number },
    options: { steps?: number } = {}
  ): Promise<void> {
    const deltaX = typeof delta === 'number' ? 0 : (delta.x ?? 0);
    const deltaY = typeof delta === 'number' ? delta : (delta.y ?? 0);

    // The pointer goes there first: a wheel lands on whatever panel is under it.
    await this.moveTo(target);
    await this.page.waitForTimeout(Math.round(this.rng.between(120, 260)));

    await this.wheelBy(deltaX, deltaY, options.steps);
    await this.settle();
  }

  /**
   * Wait for a visible target, then let the viewer notice it. Named `settle`, not `then`: an object
   * with `then` is a thenable to `await`.
   */
  async waitFor(
    selector: string,
    options: { timeoutMs?: number; settle?: number } = {}
  ): Promise<void> {
    // `visible=true`: a hidden tab stays mounted, so the first match may be invisible.
    await this.page.waitForSelector(`${selector} >> visible=true`, {
      timeout: options.timeoutMs ?? 30_000
    });
    await this.read(options.settle ?? 320);
  }
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
