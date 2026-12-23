/**
 * Waits until every chart on a page has drawn its canvas, for the pixel check.
 *
 * The chart view and ECharts are lazy chunks. On a Storybook that has just started, the first
 * chart scene can pass every gate of `waitForStory` while the chart's panel is still empty, and
 * the capture is then a picture of an empty panel. The expressions cross to the page as strings,
 * because `tsconfig.scripts.json` has no DOM lib.
 */
import type { CdpPage } from './cdp';

/** True when a chart is the current result view: the active Chart tab, or the compact select. */
export const CHART_DUE = `(() => {
  const tab = document.querySelector('[data-testid="result-view-chart"]');
  const chosen = !!tab && tab.className.includes('text-primary');
  const select = [...document.querySelectorAll('[role="combobox"], button')]
    .some((el) => el.textContent?.trim() === 'Chart' && el.getAttribute('aria-haspopup'));
  return chosen || select;
})()`;

/** True when there is a rendered chart and each one holds a canvas. */
export const CHARTS_DRAWN = `(() => {
  const panels = [...document.querySelectorAll('[data-testid="chart-display"]')];
  return panels.length > 0 && panels.every((p) => p.querySelector('canvas'));
})()`;

/**
 * Waits for the charts when a chart is due, and returns at once on every other scene. It is soft,
 * as the loader gate is: after the timeout it captures what is there, and the diff shows it.
 */
export async function waitForCharts(page: CdpPage, timeoutMs = 10_000): Promise<void> {
  if (!(await page.evaluate<boolean>(CHART_DUE))) return;
  await page.waitFor(CHARTS_DRAWN, timeoutMs, 'the charts to draw').catch(() => undefined);
}
