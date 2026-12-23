/**
 * Check that no panel width breaks the content.
 *
 * ```
 * bun run layout:check                          # every story but Components/*, at four widths
 * bun run layout:check 'Tab Views/*'            # a selector, same syntax as `bun run shot`
 * bun run layout:check 'Modals/A*' 'Modals/C*'  # several, and a story matching ANY is checked
 * bun run layout:check --widths 280,420,2400    # your own ladder
 * bun run layout:check --all                    # every story in the catalog
 * ```
 *
 * `decisions/no-width-may-break-the-content.md` names the `Modals/*` batches; the whole group takes
 * hours. happy-dom computes no layout, so only a real browser sweep catches these: `overflow`
 * (unreachable content), `clipped` (an ellipsis with no title), `overlap` and `sideways`. Taste is
 * out of scope. `data-layout-check-ignore` opts a subtree out, with a written reason beside it.
 */

import { type CdpClient, CdpPage } from '../lib/browser/cdp';
import {
  fetchIndex,
  launchBrowser,
  openStorybook,
  type StoryEntry,
  storyUrl,
  waitForStory
} from '../lib/browser/storybookHarness';

/** Tall enough that a width sweep never measures height. */
const TALL = 2200;

/** The height sweep's width and ladder, since vertical breakage is mostly independent of width. */
const HEIGHT_SWEEP_WIDTH = 1520;
const SWEEP_HEIGHTS = [380, 560, 900, 1400];

/** Bracketing every container-query breakpoint, since a breakpoint fails just past itself. */
const DEFAULT_WIDTHS = [280, 340, 420, 560, 760, 1080, 1120, 1480, 1520, 2000, 2400];

/** Four widths for a whole-app run; a selector gets the full ladder. */
const SWEEP_WIDTHS = [320, 760, 1520, 2400];

/** Every whole-app scene; `Components/*` only by name or `--all`. */
const DEFAULT_SELECTOR = '*';
const SKIPPED_UNLESS_ASKED = /^Components\//;

type FindingKind =
  'overflow' | 'vclip' | 'clipped' | 'overlap' | 'sideways' | 'offscreen' | 'threw' | 'unmeasured';

/** One measurement point. `axis` decides how it is labelled, so a row says which sweep it is. */
type Viewport = { width: number; height: number; axis: 'w' | 'h' };

const viewportLabel = (v: Viewport): string => (v.axis === 'w' ? `${v.width}w` : `${v.height}h`);

type Finding = { kind: FindingKind; where: string; detail: string };

type Options = {
  /** Every selector given. A story matching ANY of them is checked. */
  selectors: string[];
  /** True when no selector was given, so the sweep ladder and the `Components/*` skip apply. */
  isSweep: boolean;
  widths: number[];
  heights: number[];
  /**
   * The Storybook's URL. Empty until the run finds or starts this checkout's Storybook, unless
   * `--url` names one.
   */
  url: string;
  theme?: string;
  settle: number;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    selectors: [DEFAULT_SELECTOR],
    isSweep: true,
    widths: [],
    heights: [],
    url: '',
    settle: 500
  };
  let explicitWidths: number[] | null = null;
  let explicitHeights: number[] | null = null;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case '--heights':
        explicitHeights = next()
          .split(',')
          .map((h) => Number(h.trim()))
          .filter((h) => Number.isFinite(h) && h > 0);
        break;
      case '--widths':
        explicitWidths = next()
          .split(',')
          .map((w) => Number(w.trim()))
          .filter((w) => Number.isFinite(w) && w > 0);
        break;
      case '--url':
        options.url = next().replace(/\/$/, '');
        break;
      case '--theme':
        options.theme = next();
        break;
      case '--settle':
        options.settle = Number(next());
        break;
      case '--all':
        options.selectors = [DEFAULT_SELECTOR];
        options.isSweep = false;
        break;
      default:
        if (arg !== undefined) rest.push(arg);
    }
  }

  if (rest.length > 0) {
    options.selectors = rest;
    options.isSweep = false;
  }
  options.widths = explicitWidths ?? (options.isSweep ? SWEEP_WIDTHS : DEFAULT_WIDTHS);
  options.heights = explicitHeights ?? SWEEP_HEIGHTS;
  if (options.widths.length === 0 && options.heights.length === 0) {
    throw new Error('--widths and --heights left nothing to check');
  }
  return options;
}

/** `Title/Name`, a bare story id, or either with `*` wildcards — same shapes as `bun run shot`. */
function matches(entry: StoryEntry, selector: string): boolean {
  const pattern = new RegExp(
    `^${selector
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i'
  );
  return (
    pattern.test(`${entry.title}/${entry.name}`) ||
    pattern.test(entry.id) ||
    pattern.test(entry.name)
  );
}

/** The judgement, run in the page, since each check needs ancestors' computed styles. */
const PROBE = String.raw`(() => {
  /*
   * Every surface the app PORTALS is a sibling of the story root, not a descendant of it.
   *
   * All 22 'createPortal' call sites in the renderer target 'document.body' — every dropdown,
   * menu, tooltip, popover, the toast stack and the tab drag preview. Scanning only
   * '#storybook-root' measured none of them, at any width, ever. That is the real reason a fixed
   * 360px toast stack in a 320px window reported CLEAN: not an exclusion deciding it was fine,
   * but a scan that never reached it.
   *
   * Storybook's own chrome stays out. Its docs container, its 'sb-'-prefixed status elements and
   * the non-rendering tags are the iframe's furniture rather than the app's layout.
   */
  const SB_CHROME = '#storybook-docs,[class^="sb-"],[class*=" sb-"],script,style,link,template';
  const storyRoot = document.querySelector('#storybook-root');
  const roots = storyRoot
    ? [storyRoot, ...[...document.body.children].filter(
        (el) => el !== storyRoot && !el.matches(SB_CHROME)
      )]
    : [document.body];
  const everything = () => roots.flatMap((r) => [r, ...r.querySelectorAll('*')]);
  const findings = [];
  const CAP = 12;

  /*
   * Scaffolding: elements that occupy boxes without ever being LOOKED at, so a measurement of
   * them is not a claim about the interface.
   *
   * - SimpleBar's auto-height observers are offscreen probes it uses to detect resizes. They
   *   report 9px of overflow on every scroller in the app, at every width, forever.
   * - 'colgroup' and 'col' size a table's columns and paint nothing. As a DOM sibling of 'thead'
   *   a colgroup spans the whole table, so it "overlaps" the header row by the header's full
   *   height in every table that has one.
   * - '.sr-only' is the visually-hidden pattern: a 1px box clipping text that only a screen
   *   reader consumes. Content larger than its box is the entire technique, so measuring it as
   *   overflow is measuring the thing working. 'isVisuallyHidden' below catches the same
   *   technique written without the class.
   * - '.monaco-aria-container' is Monaco's screen-reader live region. Monaco appends it to
   *   'document.body' at 'left: -999em', outside every editor root, so THIRD_PARTY_ROOTS below
   *   does not reach it. Its 'div.monaco-status' ("Loading...") was 28 of the 29 'Query Tab/*'
   *   findings on 2026-09-19. The rule names its children too, because they are what overflow.
   */
  const SCAFFOLDING =
    '[class*="simplebar-height-auto-observer"],[class*="simplebar-offset"],colgroup,col,.sr-only,' +
    '.monaco-aria-container,.monaco-aria-container *';

  /*
   * Monaco's whole subtree, because Monaco is a VIRTUALISED editor: it lays out a synthetic
   * canvas and scrolls it itself, so its own numbers are not claims about the app's layout.
   * Measured, in one Query Tab run: 'monaco-scrollable-element' reports 16,776,993px of overflow,
   * 'view-zones' and every 'view-lines' report ~999,826px, and 'overflow-guard' 93px. All of that
   * is the editor working, and it was 165 of the 180 findings that run produced.
   *
   * Matched with closest() rather than matches(), by ROOT rather than by class name: the
   * internals are implementation detail and a list of them would rot on the next Monaco bump.
   * The exclusion stops exactly at that root — the pane that CONTAINS an editor is app layout
   * and stays in scope, which is where a real editor-pane defect would show up.
   */
  const THIRD_PARTY_ROOTS = '.monaco-editor,.monaco-diff-editor';

  const isScaffolding = (el) =>
    el.matches(SCAFFOLDING) || el.closest(THIRD_PARTY_ROOTS) !== null;

  const classesOf = (el) =>
    (typeof el.className === 'string' ? el.className : '')
      .trim().split(/\s+/).filter((c) => c && !c.startsWith('@') && !c.includes('[')).slice(0, 3)
      .join('.');

  /*
   * An unclassed div is a finding nobody can act on, and the app has plenty of them. When the
   * element carries no usable class of its own the label walks up until it finds one, so the
   * report says WHERE rather than just 'div'.
   */
  const label = (el) => {
    const own = classesOf(el);
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 26);
    let where = el.tagName.toLowerCase() + (own ? '.' + own : '');
    if (!own) {
      for (let p = el.parentElement, hops = 0; p && hops < 4; p = p.parentElement, hops++) {
        const cls = classesOf(p);
        if (cls) {
          where += ' in ' + p.tagName.toLowerCase() + '.' + cls;
          break;
        }
      }
    }
    return where + (text ? ' "' + text + '"' : '');
  };

  // An ancestor that scrolls only excuses a clipped descendant if it has somewhere to scroll TO.
  // Unconditionally, this exemption hid a table whose cells clipped their own contents inside a
  // body scroller that fit perfectly: 'shop.orders' was simply gone and nothing could bring it
  // back. The scroller has to actually overflow for the text to be reachable by scrolling it.
  const rescuedByAncestor = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true;
    }
    return false;
  };

  /*
   * The same question on the vertical axis, and it needs a different rule.
   *
   * Horizontal overflow is almost always a fault. VERTICAL overflow is how pages work — a long
   * document scrolls, and reporting that would report everything. What is a fault is a box that
   * CLIPS vertically with nothing able to scroll it: 'overflow-y: hidden' over content taller
   * than itself, which is content nothing can reach. So this one requires the clip to be
   * explicit rather than merely possible.
   */
  const verticallyRescued = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return true;
    }
    return false;
  };

  /*
   * Overflow caused ONLY by out-of-flow children is not a clip.
   *
   * A child placed deliberately outside its parent extends that parent's scroll area while
   * nothing in the layout is wrong: the tree's column-resize handle is 'position: absolute;
   * right: -3px' so it can be grabbed from both sides of the border, the sidebar's validation
   * shield sits at 'right: -3', and '.sr-only' is absolute with a negative margin. Reported
   * naively that is 3px on every tree header and every checkbox in the app, forever, at every
   * width — and it replaced the narrow '.sr-only'-parent exception this started with.
   *
   * A TRANSFORMED child counts as out-of-flow for the same reason: a transform decouples where
   * something is painted from where it was laid out, and clipping a moved child is routinely the
   * mechanism rather than a fault. The indeterminate progress bar is 40% of its track sliding
   * from 'translateX(-100%)' to 'translateX(350%)' behind 'overflow: hidden' — that is the
   * animation, and it reported 42-50px on every loader in the app, the number varying with which
   * frame the shutter caught.
   *
   * An element with NO element children keeps its finding: there the overflow is its own text,
   * which is the case the rule exists for. The gap is an element that has children AND overflows
   * with its own text while every child fits; rare, and the alternative is noise everywhere.
   *
   * **Both axes (2026-09-30).** The vertical rule did not ask this at first, and the Database Map
   * on React Flow showed why it has to. React Flow's viewport is a full-size container moved by
   * 'translate()', so a map centred 671px down made the pane's scroll height 671px taller than
   * the pane, with every box on screen. That is the transformed-child case above, on the other
   * axis.
   */
  const overflowIsInFlow = (el, axis = 'x') => {
    const kids = [...el.children];
    if (kids.length === 0) return true;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const inner =
      axis === 'x'
        ? box.right - parseFloat(style.borderRightWidth || '0')
        : box.bottom - parseFloat(style.borderBottomWidth || '0');
    for (const kid of kids) {
      const cs = getComputedStyle(kid);
      if (cs.position === 'absolute' || cs.position === 'fixed') continue;
      if (cs.transform !== 'none') continue;
      const edge = axis === 'x' ? kid.getBoundingClientRect().right : kid.getBoundingClientRect().bottom;
      if (edge > inner + 1) return true;
    }
    return false;
  };

  if (document.documentElement.scrollWidth > window.innerWidth + 1) {
    findings.push({
      kind: 'sideways',
      where: 'document',
      detail: document.documentElement.scrollWidth + 'px in ' + window.innerWidth
    });
  }

  /*
   * A 'position: fixed' element is measured against the VIEWPORT, and nothing else here can see
   * it hang off one.
   *
   * Every other check asks whether a box fits inside its PARENT, and a fixed element's parent is
   * no longer where it is painted — 'overflowIsInFlow' skips it for exactly that reason, and the
   * reason is right for a child inside a box. It is wrong for an element positioned against the
   * viewport, which is the one case where out-of-flow still means off-screen. The 'sideways'
   * check does not reach it either: a fixed box does not extend the document's scroll width, so
   * a panel hanging over the right edge moves no scrollbar and leaves no trace.
   *
   * The case that found it: a fixed 'w-[360px]' toast stack centred in a 320px window hangs 20px
   * off each side, and this script called it clean.
   *
   * Two exclusions, both deliberate:
   *
   * - A fixed element under a transformed, filtered or paint-contained ancestor is positioned
   *   against THAT ancestor instead of the viewport, so its box is not a claim about the screen
   *   edge and the geometry here would be measuring the wrong containing block.
   * - An element lying ENTIRELY outside the viewport is parked, not cut. Tooltips wait at
   *   'top: -9999' until they have been measured, and a parked box is indistinguishable from a
   *   panel that should be on screen and is not. Only a box that is partly visible is reported,
   *   which is the shape of the defect this exists for.
   */
  const viewportFixed = (el) => {
    if (getComputedStyle(el).position !== 'fixed') return false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none') return false;
      if ((cs.contain || '').includes('paint') || (cs.contain || '').includes('layout')) return false;
    }
    return true;
  };

  /*
   * The visually-hidden idiom, recognised by its RECIPE rather than by a class name.
   *
   * '.sr-only' is in SCAFFOLDING above, and that covers only the sites using the class.
   * react-day-picker writes the identical thing inline on its caption live region: absolute, a
   * 1px box, overflow hidden, clip rect(0 0 0 0). It reported 83px of overflow and 16px of
   * vertical clip on every calendar in the app, at every width, and both numbers are the
   * technique working — the text is there for a screen reader and clipped away from everyone else.
   *
   * The test is the CLIP, not the size. A box squeezed to a pixel by a layout bug still holds
   * unreachable text and is still a finding; this one is clipped on purpose and says so.
   */
  const isVisuallyHidden = (cs) => {
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
    if (cs.overflow !== 'hidden' && cs.overflowX !== 'hidden') return false;
    const clip = (cs.clip || '').replace(/[\spx]/g, '');
    const clipPath = (cs.clipPath || '').replace(/\s/g, '');
    return clip === 'rect(0,0,0,0)' || clip === 'rect(0000)' || clipPath === 'inset(50%)';
  };

  for (const el of everything()) {
    if (el.closest('[data-layout-check-ignore]') || isScaffolding(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
    if (!viewportFixed(el)) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;

    const off = [];
    if (r.left < -2) off.push(Math.round(-r.left) + 'px past the left');
    if (r.right > vw + 2) off.push(Math.round(r.right - vw) + 'px past the right');
    if (r.top < -2) off.push(Math.round(-r.top) + 'px past the top');
    if (r.bottom > vh + 2) off.push(Math.round(r.bottom - vh) + 'px past the bottom');
    if (off.length > 0 && findings.length < CAP) {
      findings.push({ kind: 'offscreen', where: label(el), detail: off.join(', ') });
    }
  }

  for (const el of everything()) {
    if (el.closest('[data-layout-check-ignore]') || isScaffolding(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (isVisuallyHidden(cs)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    const over = el.scrollWidth - el.clientWidth;
    const ellipsis = cs.textOverflow === 'ellipsis';
    const clipsHorizontally =
      cs.overflowX === 'visible' || cs.overflowX === 'hidden' || cs.overflowX === 'clip';

    // Content that is wider than its box and has nothing to scroll it. An ellipsis is handled
    // below instead: it is deliberate, and the question there is whether the text is recoverable.
    // A text field's overflow is its own value, which the caret scrolls: it is reachable.
    const textField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (
      over > 2 &&
      clipsHorizontally &&
      !ellipsis &&
      !textField &&
      el.clientWidth > 0 &&
      overflowIsInFlow(el)
    ) {
      if (!rescuedByAncestor(el) && findings.length < CAP) {
        findings.push({ kind: 'overflow', where: label(el), detail: 'by ' + over + 'px' });
      }
    }

    // Vertically clipped with nothing to scroll it. Only an explicit hidden/clip counts:
    // visible overflow is still legible, and auto/scroll is a scroller doing its job.
    const under = el.scrollHeight - el.clientHeight;
    const clipsVertically = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    if (
      under > 2 &&
      clipsVertically &&
      el.clientHeight > 0 &&
      overflowIsInFlow(el, 'y') &&
      findings.length < CAP
    ) {
      if (!verticallyRescued(el)) {
        findings.push({ kind: 'vclip', where: label(el), detail: 'by ' + under + 'px tall' });
      }
    }

    // Truncated with nothing behind it: no title on the element, none on an ancestor.
    if (ellipsis && over > 1 && findings.length < CAP) {
      const recoverable =
        el.getAttribute('title') ||
        el.getAttribute('aria-label') ||
        el.closest('[title],[aria-label]');
      if (!recoverable) {
        findings.push({ kind: 'clipped', where: label(el), detail: 'by ' + over + 'px, no title' });
      }
    }
  }

  // Siblings in the same normal flow whose boxes intersect. Absolutely positioned and floated
  // elements are excluded: overlapping is what they are for.
  const inFlow = (cs) => cs.position === 'static' && cs.display !== 'inline' && cs.float === 'none';
  for (const parent of everything()) {
    const kids = [...parent.children].filter((kid) => {
      if (isScaffolding(kid)) return false;
      const cs = getComputedStyle(kid);
      return cs.display !== 'none' && inFlow(cs);
    });
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].getBoundingClientRect();
      const b = kids[i + 1].getBoundingClientRect();
      if (a.height === 0 || b.height === 0) continue;
      // BOTH axes. Testing only the vertical bite reported every column layout in the app as
      // broken: cards in a multicol flow and members in a flex row are DOM siblings sitting side
      // by side, so one's bottom is far below the next one's top and nothing is wrong. Boxes
      // overlap when they intersect, which needs the horizontal ranges to meet as well.
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix > 2 && iy > 2 && findings.length < CAP) {
        findings.push({
          kind: 'overlap',
          where: label(kids[i]) + ' over ' + label(kids[i + 1]),
          detail: Math.round(ix) + 'x' + Math.round(iy) + 'px'
        });
      }
    }
  }

  return findings;
})()`;

async function measure(
  client: CdpClient,
  options: Options,
  entry: StoryEntry,
  viewport: Viewport
): Promise<Finding[]> {
  const page = await CdpPage.open(client);
  try {
    await page.setViewport(viewport.width, viewport.height, 1);
    await page.navigate(storyUrl(options.url, entry.id, options.theme));
    if (await waitForStory(page)) {
      return [{ kind: 'threw', where: 'the story', detail: 'Storybook rendered its error panel' }];
    }
    await new Promise((resolve) => setTimeout(resolve, options.settle));
    return (await page.evaluate<Finding[]>(PROBE)) ?? [];
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * One retry on a fresh page, then reported as unmeasured, so a lost target does not end the run.
 */
async function checkStory(
  client: CdpClient,
  options: Options,
  entry: StoryEntry,
  viewport: Viewport
): Promise<Finding[]> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await measure(client, options, entry, viewport);
    } catch (error) {
      if (attempt === 2) {
        const message = error instanceof Error ? error.message : String(error);
        return [{ kind: 'unmeasured', where: 'the browser', detail: message.slice(0, 90) }];
      }
    }
  }
  return [];
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const storybook = await openStorybook(options.url || undefined);
  options.url = storybook.url;

  try {
    const index = await fetchIndex(storybook.url);
    const stories = index
      .filter((entry) => options.selectors.some((selector) => matches(entry, selector)))
      .filter((entry) => !(options.isSweep && SKIPPED_UNLESS_ASKED.test(entry.title)));
    if (stories.length === 0) {
      console.error(`No story matched ${options.selectors.join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const viewports: Viewport[] = [
      ...options.widths.map((width) => ({ width, height: TALL, axis: 'w' as const })),
      ...options.heights.map((height) => ({
        width: HEIGHT_SWEEP_WIDTH,
        height,
        axis: 'h' as const
      }))
    ];
    console.log(
      `layout-check: ${stories.length} ${stories.length === 1 ? 'story' : 'stories'} × ` +
        `${options.widths.length}w + ${options.heights.length}h = ` +
        `${viewports.length} points each
`
    );

    const browser = await launchBrowser();
    let total = 0;
    try {
      for (const entry of stories) {
        const rows: string[] = [];
        for (const viewport of viewports) {
          const findings = await checkStory(browser.client, options, entry, viewport);
          total += findings.length;
          for (const finding of findings) {
            rows.push(
              `  ${viewportLabel(viewport).padStart(6)}  ${finding.kind.padEnd(9)} ${finding.where} — ${finding.detail}`
            );
          }
        }
        if (rows.length > 0) {
          console.log(`${entry.title}/${entry.name}`);
          console.log(rows.join('\n'));
          console.log('');
        }
      }
    } finally {
      await browser.stop();
    }

    if (total === 0) {
      console.log('clean: no width broke any content');
    } else {
      console.log(
        `${total} finding${total === 1 ? '' : 's'}. ` +
          'See .wiki/decisions/no-width-may-break-the-content.md'
      );
      process.exitCode = 1;
    }
  } finally {
    storybook.kill?.();
  }
}

await main();
