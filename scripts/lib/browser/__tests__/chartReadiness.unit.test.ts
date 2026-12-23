import { describe, expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import { CHART_DUE, CHARTS_DRAWN } from '../chartReadiness';

/** Runs one of the page expressions against `html`, the way the pixel check runs it in a page. */
function evaluate(expression: string, html: string): boolean {
  const window = new Window();
  window.document.body.innerHTML = html;
  return new Function('document', `return ${expression};`)(window.document) as boolean;
}

const tab = (active: boolean) =>
  `<button data-testid="result-view-chart" class="${active ? 'text-primary' : 'text-foreground-tertiary'}">Chart</button>`;

describe('the pixel check waits for charts', () => {
  it('sees a chart due when the Chart tab or the compact select is the current view', () => {
    expect(evaluate(CHART_DUE, tab(true))).toBe(true);
    expect(evaluate(CHART_DUE, '<button aria-haspopup="listbox">Chart</button>')).toBe(true);
  });

  it('sees no chart due on a table scene, so the wait returns at once', () => {
    expect(evaluate(CHART_DUE, tab(false))).toBe(false);
    expect(evaluate(CHART_DUE, '<div data-testid="provider-result-grid"></div>')).toBe(false);
  });

  it('counts the charts drawn only when every panel holds a canvas', () => {
    const panel = (canvas: boolean) =>
      `<div data-testid="chart-display">${canvas ? '<canvas></canvas>' : ''}</div>`;
    expect(evaluate(CHARTS_DRAWN, panel(true) + panel(true))).toBe(true);
    expect(evaluate(CHARTS_DRAWN, panel(true) + panel(false))).toBe(false);
    expect(evaluate(CHARTS_DRAWN, '')).toBe(false);
  });
});
