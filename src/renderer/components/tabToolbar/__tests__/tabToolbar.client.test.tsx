import { TabToolbar } from '@renderer/components/tabToolbar';
import { SURFACE_VIEWS } from '@renderer/workspace/surfaces/surfacePresentation';
import { render, screen } from '@testing-library/react';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

/**
 * The strip at the top of a tab, and the rule that every tab wears the same one.
 *
 * `guides/tab-conventions.md` is the page; this file is what makes it real, so that no tab spells
 * its own box, horizontal padding, column gap or ground.
 */

describe('TabToolbar', () => {
  const rowOf = (container: HTMLElement) => container.firstElementChild as HTMLElement;

  it('is one wrapping row with the box the guide states', () => {
    const { container } = render(<TabToolbar>controls</TabToolbar>);
    const row = rowOf(container);

    // 33px is `py-1` around a 24px control row plus the edge; the classes are what a rendered
    // test can see, and `bun run layout:check` measures the box in a real browser.
    for (const token of [
      'flex',
      'flex-wrap',
      'items-center',
      'gap-x-2',
      'gap-y-1',
      'px-2',
      'py-1',
      'border-b',
      'border-border',
      'shrink-0',
      'bg-background-secondary'
    ]) {
      expect(row.className.split(/\s+/), token).toContain(token);
    }
  });

  /**
   * A tab toolbar narrows because its PANEL narrows, which a viewport query cannot see — a split
   * workspace has two panels at one viewport width. `.query-toolbar`'s three container queries in
   * `assets/main.css` key off this.
   */
  it('is its own container', () => {
    const { container } = render(<TabToolbar>controls</TabToolbar>);
    expect(rowOf(container).className.split(/\s+/)).toContain('@container');
  });

  it('puts the right group behind an ml-auto, and omits it when there is none', () => {
    const { container, rerender } = render(
      <TabToolbar right={<span data-testid="status">live</span>}>controls</TabToolbar>
    );
    const group = screen.getByTestId('status').parentElement as HTMLElement;
    expect(group.className.split(/\s+/)).toContain('ml-auto');

    // `ml-auto` on the GROUP rather than `justify-between` on the row: under `flex-wrap` a line
    // holding one item packs it to the START, so `justify-between` would put the right group on
    // the LEFT of its own row the moment the toolbar wraps.
    expect(rowOf(container).className).not.toContain('justify-between');

    rerender(<TabToolbar>controls</TabToolbar>);
    expect(rowOf(container).querySelector('.ml-auto')).toBeNull();
  });

  /**
   * Two strips on `background-secondary` with an edge each read as one 66px block, which is what
   * the Cluster Monitor is: its own toolbar, then Slow Queries' below it.
   */
  it('takes the page ground when nested, so two stacked strips stay apart', () => {
    const { container } = render(<TabToolbar nested>controls</TabToolbar>);
    const tokens = rowOf(container).className.split(/\s+/);
    expect(tokens).toContain('bg-background');
    expect(tokens).not.toContain('bg-background-secondary');
  });

  it('passes a className through, for the container queries that key off one', () => {
    const { container } = render(<TabToolbar className="query-toolbar">controls</TabToolbar>);
    expect(rowOf(container).className.split(/\s+/)).toContain('query-toolbar');
  });
});

/**
 * The forcing function. The tab types are read out of the presentation registry rather than
 * listed here, so adding a new tab type fails this test until its toolbar is named below and that
 * file imports the component. A tab with no controls is listed in `NO_TOOLBAR` with the reason
 * instead. That is the same shape as `modals.stories.tsx` opening with "every modal in the
 * registry".
 *
 * What it cannot see, because every gate in this repo reads source text: a tab that renders a
 * second strip of its own without the component, as the Slow Queries row did. Its file is named
 * below for that reason.
 */
describe('every tab type with controls wears the shared toolbar', () => {
  /** Tab type → the file that renders its toolbar. */
  const TOOLBAR_OF: Record<string, string> = {
    // Mounted by `tabPanel.view.tsx`, OUTSIDE `QueryTabView` — see `assets/main.css`'s note on
    // why the 260-350px band could show an editor with the toolbar's controls missing.
    query: 'features/mongodbQuery/queryToolbar/queryToolbar.view.tsx',
    markdown: 'features/markdownViewer/markdownViewer.view.tsx',
    'cluster-monitor': 'features/clusterMonitor/clusterMonitor.view.tsx',
    'user-management': 'features/userManagement/userManagement.view.tsx',
    'database-map': 'features/databaseMap/databaseMap.view.tsx',
    // The query toolbar's own view over the draft, mounted as a query tab's is.
    'provider-query': 'features/mongodbQuery/queryToolbar/queryToolbar.view.tsx'
  };

  /**
   * Tab type → its view, for a tab with no toolbar. A tab without controls has nothing to put in
   * one. The JSON viewer's strip held only the title and a language chip, which repeat the tab
   * strip, and no caller passed a title, so it never rendered in the app. The Redis tab's entry
   * view only hosts the key browser and the console.
   */
  const NO_TOOLBAR: Record<string, string> = {
    'json-viewer': 'features/jsonViewer/jsonViewer.view.tsx',
    redis: 'features/redis/index.tsx'
  };

  /** The nested strips — a tab may render more than one, and each is still a `TabToolbar`. */
  const NESTED = ['features/clusterMonitor/slowQueries/slowQueries.view.tsx'];

  it('names a toolbar, or the reason for none, for every surface the registry renders', () => {
    const types = Object.keys(SURFACE_VIEWS);
    expect(types.length).toBeGreaterThan(0);
    expect(types.sort()).toEqual([...Object.keys(TOOLBAR_OF), ...Object.keys(NO_TOOLBAR)].sort());
  });

  // A tab listed without a toolbar that grows one belongs in `TOOLBAR_OF`, not here.
  /** Whether the file imports the shared toolbar, read from the parse. */
  const importsToolbar = (path: string) =>
    readRendererFile(path).imports.some(
      (each) => each.specifier === '@renderer/components/tabToolbar'
    );

  it.each(Object.entries(NO_TOOLBAR))('%s → %s renders no toolbar', (_type, path) => {
    expect(importsToolbar(path)).toBe(false);
  });

  it.each([...Object.entries(TOOLBAR_OF), ...NESTED.map((p) => ['nested', p] as const)])(
    '%s → %s imports TabToolbar',
    (_type, path) => {
      expect(importsToolbar(path)).toBe(true);
    }
  );
});
