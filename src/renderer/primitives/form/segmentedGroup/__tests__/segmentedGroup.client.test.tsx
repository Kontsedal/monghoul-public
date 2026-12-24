import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import { fireEvent, render, screen } from '@testing-library/react';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { useState } from 'react';
import { MdHistory, MdPlayArrow } from 'react-icons/md';
import { describe, expect, it, vi } from 'vitest';

/**
 * The segmented control, and the decisions a hand-rolled copy gets wrong.
 *
 * Every claim here is one a rendered test can actually see: the accessibility tree, the DOM
 * shape, and the class list. **What it cannot see is the paint**: happy-dom computes no styles, so
 * copies can drift to different heights without a test failing. The geometry is held by
 * `primitiveTypeLadder.client.test.ts`, which greps the recipes, and by `bun run layout:check` in a real
 * browser.
 */

const VIEWS: SegmentedOption<'metrics' | 'operations'>[] = [
  { key: 'metrics', label: 'Metrics' },
  { key: 'operations', label: 'Operations' }
];

function Controlled<K extends string | number>({
  options,
  initial,
  onPick
}: {
  options: SegmentedOption<K>[];
  initial: K;
  onPick?: (key: K) => void;
}) {
  const [value, setValue] = useState<K>(initial);
  return (
    <SegmentedGroup
      options={options}
      value={value}
      onChange={(key) => {
        setValue(key);
        onPick?.(key);
      }}
      ariaLabel="Monitor view"
    />
  );
}

describe('SegmentedGroup', () => {
  it('is a named radio group of radios, one of which is checked', () => {
    render(<Controlled options={VIEWS} initial="metrics" />);

    expect(screen.getByRole('radiogroup', { name: 'Monitor view' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Metrics' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Operations' })).not.toBeChecked();
  });

  it('reports the key that was picked, and nothing when the pick has not moved', () => {
    const onPick = vi.fn();
    render(<Controlled options={VIEWS} initial="metrics" onPick={onPick} />);

    // The already-chosen segment writes nothing: React calls `onChange` for a radio only when
    // its checked value moved. The nine `<button>` copies fired on every click.
    fireEvent.click(screen.getByRole('radio', { name: 'Metrics' }));
    expect(onPick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: 'Operations' }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith('operations');
    expect(screen.getByRole('radio', { name: 'Operations' })).toBeChecked();
  });

  /** Two of the nine call sites key on a number: the poll interval and the profiling level. */
  it('carries a numeric key type through to the handler', () => {
    const onPick = vi.fn();
    render(
      <Controlled
        options={[
          { key: 1000, label: '1s' },
          { key: 5000, label: '5s' }
        ]}
        initial={1000}
        onPick={onPick}
      />
    );

    fireEvent.click(screen.getByRole('radio', { name: '5s' }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith(5000);
  });

  it('marks the chosen segment with the selection wash and nothing else', () => {
    render(<Controlled options={VIEWS} initial="metrics" />);
    const box = (name: string) =>
      screen.getByRole('radio', { name }).nextElementSibling as HTMLElement;

    expect(box('Metrics').className).toContain('bg-selection');
    expect(box('Metrics').className).toContain('text-foreground');

    /*
     * The three things the chosen side must NOT take, and each was a real copy:
     * `--color-primary` as a fill is the ACTION treatment, `--color-primary` as the label is the
     * pair that falls under 4.5:1 in five themes, and a shadow inside the group's
     * `overflow-hidden` doubles its border. The primitive's header carries the measurements.
     */
    const tokens = box('Metrics').className.split(/\s+/);
    for (const banned of ['bg-primary', 'bg-action', 'text-primary']) {
      expect(tokens, banned).not.toContain(banned);
    }
    // Token-wise for the shadow, because the one in the recipe is an `[input:focus-visible+&]:` focus
    // ring — an inset rectangle that appears only while a segment holds keyboard focus, which is
    // the opposite of a permanent edge. A substring check cannot tell the two apart.
    expect(tokens.filter((t) => t.startsWith('shadow') || t.startsWith('ring'))).toEqual([]);
  });

  it('rings only the segment whose input has the focus', () => {
    render(<Controlled options={VIEWS} initial="metrics" />);
    const label = screen.getByRole('radio', { name: 'Operations' })
      .nextElementSibling as HTMLElement;
    const tokens = label.className.split(/\s+/);
    // `input:focus-visible + label`: the next sibling. `peer-focus-visible` is `~`, every later
    // sibling, so a focused first segment ringed all of the others too.
    expect(tokens.some((t) => t.startsWith('[input:focus-visible+&]:'))).toBe(true);
    expect(tokens.some((t) => t.startsWith('peer-focus-visible'))).toBe(false);
  });

  it('gives the unchosen segment the field surface, and a hover the chosen one does not get', () => {
    render(<Controlled options={VIEWS} initial="metrics" />);
    const unchosen = screen.getByRole('radio', { name: 'Operations' })
      .nextElementSibling as HTMLElement;

    // The same ground `form/fieldSurface.ts` gives an `Input`, so a group beside one matches.
    expect(unchosen.className).toContain('bg-background-secondary');
    expect(unchosen.className).toContain('hover:bg-hover');
    // And the chosen side has none: a hover there would promise that clicking does something.
    const chosen = screen.getByRole('radio', { name: 'Metrics' }).nextElementSibling as HTMLElement;
    expect(chosen.className).not.toContain('hover:');
  });

  it('keeps the accessible name when a width hides the visible label', () => {
    render(
      <Controlled
        options={[
          { key: 'live', label: 'Live', icon: MdPlayArrow, labelClass: '@max-[300px]:hidden' },
          { key: 'history', label: 'History', icon: MdHistory, labelClass: '@max-[300px]:hidden' }
        ]}
        initial="live"
      />
    );

    // The class is on the SPAN, so the icon survives the narrow panel — and the name is on the
    // input, so a hidden label does not leave an unnamed control.
    const live = screen.getByRole('radio', { name: 'Live' });
    const span = (live.nextElementSibling as HTMLElement).querySelector('span');
    expect(span?.className).toBe('@max-[300px]:hidden');
    expect(span).toHaveTextContent('Live');
  });

  it('renders a badge after the label', () => {
    render(
      <Controlled
        options={[
          { key: 'live', label: 'Live' },
          { key: 'history', label: 'History', badge: <span data-testid="count">12</span> }
        ]}
        initial="live"
      />
    );

    expect(screen.getByTestId('count')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'History' }).nextElementSibling).toHaveTextContent(
      'History12'
    );
  });

  it('puts every segment out of reach when the group is disabled', () => {
    render(
      <SegmentedGroup
        options={VIEWS}
        value="metrics"
        onChange={() => {}}
        disabled
        ariaLabel="Monitor view"
      />
    );

    for (const name of ['Metrics', 'Operations']) {
      expect(screen.getByRole('radio', { name })).toBeDisabled();
    }
    // `pointer-events-none` on the GROUP as well, so the unchosen hover cannot fire either.
    expect(screen.getByRole('radiogroup').className).toContain('pointer-events-none');
  });

  it('names each segment from the prefix, and lets one option override it', () => {
    render(
      <SegmentedGroup
        options={[
          { key: 1000, label: '1s', testId: 'monitor-interval-1s' },
          { key: 5000, label: '5s' }
        ]}
        value={1000}
        onChange={() => {}}
        testIdPrefix="interval"
        ariaLabel="Refresh interval"
      />
    );

    // Keyed on the LABEL for the one that overrides, because `1s` is what the segment says and
    // what a scene reaching for it is thinking of — the millisecond value is not on screen.
    expect(screen.getByTestId('monitor-interval-1s')).toBeInTheDocument();
    expect(screen.getByTestId('interval-5000')).toBeInTheDocument();
  });

  /**
   * Two groups sharing a radio `name` are ONE radio group to the browser, so the arrow keys walk
   * out of one control and into the other — and Slow Queries draws two of these in one toolbar.
   * `useId` per instance is what prevents it.
   */
  it('gives two groups on one screen separate radio names', () => {
    render(
      <>
        <Controlled options={VIEWS} initial="metrics" />
        <Controlled
          options={[
            { key: 'live', label: 'Live' },
            { key: 'history', label: 'History' }
          ]}
          initial="live"
        />
      </>
    );

    const nameOf = (label: string) =>
      (screen.getByRole('radio', { name: label }) as HTMLInputElement).name;
    expect(nameOf('Metrics')).toBe(nameOf('Operations'));
    expect(nameOf('Live')).toBe(nameOf('History'));
    expect(nameOf('Metrics')).not.toBe(nameOf('Live'));
  });
});

/**
 * The tiles layout (2026-09-23), for the New theme form's style tiles: the same radio group,
 * drawn as a wrapping grid of pictures. What must hold is that it is still the SAME control.
 */
describe('SegmentedGroup tiles', () => {
  const STYLES: SegmentedOption<string>[] = ['one', 'two', 'three', 'four', 'five', 'six'].map(
    (key) => ({
      key,
      label: key,
      description: `The ${key} style`,
      preview: <span data-testid={`preview-${key}`} />
    })
  );

  function Tiles({ onPick }: { onPick?: (key: string) => void }) {
    const [value, setValue] = useState('one');
    return (
      <SegmentedGroup
        layout="tiles"
        options={STYLES}
        value={value}
        onChange={(key) => {
          setValue(key);
          onPick?.(key);
        }}
        ariaLabel="Generation style"
      />
    );
  }

  it('is the same named radio group, with six options', () => {
    render(<Tiles />);
    const group = screen.getByRole('radiogroup', { name: 'Generation style' });
    expect(group.querySelectorAll('input[type="radio"]')).toHaveLength(6);
    expect(screen.getByRole('radio', { name: 'one' })).toBeChecked();
  });

  it('draws each preview inside its tile, with the description as the tooltip', () => {
    render(<Tiles />);
    const tile = screen.getByTestId('preview-three').closest('label') as HTMLElement;
    expect(tile).toHaveAttribute('title', 'The three style');
    expect(tile).toHaveTextContent('three');
  });

  it('lays out as a wrapping grid, with no border of its own', () => {
    render(<Tiles />);
    const classes = screen.getByRole('radiogroup').className.split(/\s+/);
    expect(classes).toContain('grid');
    expect(classes).not.toContain('border');
    expect(classes).not.toContain('overflow-hidden');
  });

  it('chooses a tile by its radio, and paints the chosen one with the selection wash', () => {
    const onPick = vi.fn();
    render(<Tiles onPick={onPick} />);
    fireEvent.click(screen.getByRole('radio', { name: 'five' }));
    expect(onPick).toHaveBeenCalledWith('five');
    const box = (label: string) =>
      screen.getByRole('radio', { name: label }).nextElementSibling as HTMLElement;
    expect(box('five').className).toContain('bg-selection');
    expect(box('one').className).not.toContain('bg-selection');
  });
});

/**
 * The wrapped layout (2026-11-27), for the MCP window's snippet names: the same radio group, drawn
 * as separate boxes that flow onto more lines.
 */
describe('SegmentedGroup wrapped', () => {
  const CLIENTS: SegmentedOption<string>[] = [
    { key: 'claude-code', label: 'Claude Code' },
    { key: 'cursor', label: 'Cursor' },
    { key: 'gemini', label: 'Gemini CLI', disabled: true, description: 'Not for this scope' }
  ];

  function Wrapped({ onPick, disabled }: { onPick?: (key: string) => void; disabled?: boolean }) {
    const [value, setValue] = useState('claude-code');
    return (
      <SegmentedGroup
        layout="wrapped"
        options={CLIENTS}
        value={value}
        disabled={disabled}
        onChange={(key) => {
          setValue(key);
          onPick?.(key);
        }}
        ariaLabel="Connect from"
        testIdPrefix="snippet-tab"
      />
    );
  }

  it('is a named radio group, and a screen reader hears each name and the chosen one', () => {
    render(<Wrapped />);
    const group = screen.getByRole('radiogroup', { name: 'Connect from' });
    expect(group.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'Claude Code' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Cursor' })).not.toBeChecked();
  });

  it('wraps and has no border or clip of its own; each box has its own edge', () => {
    render(<Wrapped />);
    const classes = screen.getByRole('radiogroup').className.split(/\s+/);
    expect(classes).toContain('flex-wrap');
    expect(classes).not.toContain('border');
    expect(classes).not.toContain('overflow-hidden');
    const box = screen.getByRole('radio', { name: 'Cursor' }).nextElementSibling as HTMLElement;
    expect(box.className).toContain('border');
    // A least height, so a label that wraps grows its box.
    expect(box.className).toContain('min-h-6');
    expect(box.className).not.toContain('whitespace-nowrap');
  });

  it('chooses a box by clicking it, and paints the chosen one with the selection wash', () => {
    const onPick = vi.fn();
    render(<Wrapped onPick={onPick} />);
    const box = (label: string) =>
      screen.getByRole('radio', { name: label }).nextElementSibling as HTMLElement;
    fireEvent.click(box('Cursor'));
    expect(onPick).toHaveBeenCalledExactlyOnceWith('cursor');
    expect(screen.getByRole('radio', { name: 'Cursor' })).toBeChecked();
    expect(box('Cursor').className).toContain('bg-selection');
    expect(box('Claude Code').className).not.toContain('bg-selection');
  });

  it('puts the test id on the radio and shares one name, so the arrow keys move in it', () => {
    render(<Wrapped />);
    const a = screen.getByTestId('snippet-tab-claude-code') as HTMLInputElement;
    const b = screen.getByTestId('snippet-tab-cursor') as HTMLInputElement;
    expect(a).toBe(screen.getByRole('radio', { name: 'Claude Code' }));
    expect(a.name).toBe(b.name);
    expect(a.name).not.toBe('');
    // happy-dom has no arrow-key walk; one shared name is what hands it to the browser.
    expect(a.type).toBe('radio');
  });

  it('takes one box, or the whole group, out of reach', () => {
    const { unmount } = render(<Wrapped />);
    expect(screen.getByRole('radio', { name: 'Gemini CLI' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Cursor' })).toBeEnabled();
    unmount();
    render(<Wrapped disabled />);
    expect(screen.getByRole('radio', { name: 'Cursor' })).toBeDisabled();
    expect(screen.getByRole('radiogroup').className).toContain('pointer-events-none');
  });
});

/**
 * The convention this primitive exists to make real, gated the only way a source grep can.
 *
 * **What it sees**: a second `role="radiogroup"` in the renderer, which is what a correctly built
 * hand-rolled copy would carry; and an `aria-pressed` button drawn in a `.map`, or two
 * `aria-pressed` buttons side by side, in the app's views and `components/`, which is how hand-rolled
 * copies are spelled. **What it does not see**: a copy with no `aria-pressed` and no radio role at
 * all, such as loose `<button>`s marked only by a class. Every gate in this repo reads source text,
 * so a rule escapes the moment its expression changes shape.
 */
const files = (folder = '') =>
  readSources(`src/renderer${folder ? `/${folder}` : ''}`).filter(
    (file) => !file.name.endsWith('.stories.tsx')
  );
const relative = (file: SourceFile) => file.name.slice('src/renderer/'.length);

/** The JSX attributes named `name` in the file. */
const attributes = (file: SourceFile, name: string) =>
  [...file.nodes()].filter((node) => node.type === 'JSXAttribute' && node.name?.name === name);

/** Whether the file draws an element with `role="radiogroup"`. */
const holdsRadioGroup = (file: SourceFile) =>
  attributes(file, 'role').some((node) => node.value?.value === 'radiogroup');

describe('SegmentedGroup is the only radio group in the renderer', { timeout: 30_000 }, () => {
  it('has no second implementation', () => {
    // The control is the primitive itself, which the same check must find.
    expect(files().filter(holdsRadioGroup).map(relative)).toEqual([
      'primitives/form/segmentedGroup/index.tsx'
    ]);
    const planted = sampleSource(
      'src/renderer/features/x.tsx',
      "// <div role='radiogroup'>\nconst c = <div role='radiogroup' />;"
    );
    expect(holdsRadioGroup(planted)).toBe(true);
  });
});

/**
 * Files where `aria-pressed` sits in a `.map` or beside another one and it is NOT a hand-rolled
 * segmented control, or is one that has not been converted yet. A new entry needs a written
 * reason. A file that no longer matches fails the second test, so the list cannot go stale.
 */
const PRESSED_ALLOWLIST: Record<string, string> = {
  'features/modals/system/logsModal/filters/logsModal.toolbar.tsx':
    'Select and Compare are two independent mode toggles, each on or off; neither excludes the other.',
  'features/databaseMap/collectionsView.tsx':
    'Each row is a selectable table row that opens a detail pane. It is a list selection, not a control.',
  'features/databaseMap/databaseMap.view.tsx':
    'One toggle button (hidden findings); the .map above it is the Kind select options.',
  'features/themeEditor/components/newThemeForm.tsx':
    'A row of sixteen-pixel colour dots that pick the brand colour. A swatch picker, not a set of named segments.',
  'features/commandPalette/commandPalette.view.tsx':
    'NOT CONVERTED: the category filter pills pick one group and carry a match count. They must keep focus in the search input (onMouseDown preventDefault), which a radio cannot.',
  'features/modals/collection/createIndexModal/createIndexModal.view.tsx':
    'Each index field has one toggle for its own sort order; the .map draws one per field, not a set of choices.',
  'features/footer/components/zoom/zoom.view.tsx':
    'NOT CONVERTED: nine zoom presets in a three-column grid inside a popover. The group has no wrapped or grid layout that fits a number grid yet.'
};

/** Whether a file draws `aria-pressed` buttons as a group: in a `.map`, or two close together. */
function drawsPressedGroup(file: SourceFile): boolean {
  const pressed = attributes(file, 'aria-pressed');
  const maps = file.callSites().filter((site) => site.name.endsWith('.map'));
  return pressed.some(
    (attribute) =>
      // Inside a `.map` callback, or below a `.map` that renders the component holding it.
      maps.some(
        (site) =>
          site.args.some((arg) => arg.start <= attribute.start && attribute.end <= arg.end) ||
          (site.line <= file.lineOf(attribute.start) &&
            file.lineOf(attribute.start) - site.line <= 40)
      ) ||
      pressed.some(
        (other) =>
          other !== attribute &&
          Math.abs(file.lineOf(other.start) - file.lineOf(attribute.start)) <= 30
      )
  );
}

/** The folders of the app's own views and of the shared components, and the renderer's root. */
const VIEW_SCOPE = ['features', 'workspace', 'results', 'components'];

let pressed: string[] | undefined;

/** The JSX files in `VIEW_SCOPE` that draw such a group, read once. */
function pressedGroups(): string[] {
  const root = files().filter((file) => !relative(file).includes('/'));
  pressed ??= [...root, ...VIEW_SCOPE.flatMap((folder) => files(folder))]
    .filter((file) => file.name.endsWith('.tsx') && drawsPressedGroup(file))
    .map(relative)
    .sort();
  return pressed;
}

describe('SegmentedGroup is also the only group of aria-pressed buttons', () => {
  it('finds no group of aria-pressed buttons outside the allowlist', () => {
    expect(pressedGroups().filter((file) => !(file in PRESSED_ALLOWLIST))).toEqual([]);
  });

  it('keeps no allowlist entry that has stopped matching, or has no reason', () => {
    const found = pressedGroups();
    expect(Object.keys(PRESSED_ALLOWLIST).filter((file) => !found.includes(file))).toEqual([]);
    for (const reason of Object.values(PRESSED_ALLOWLIST))
      expect(reason.length).toBeGreaterThan(20);
  });

  it('the check catches a mapped or paired aria-pressed button, and skips a lone one', () => {
    const planted = (text: string) =>
      drawsPressedGroup(sampleSource('src/renderer/features/x.tsx', text));
    expect(planted('const c = items.map((i) => <button aria-pressed={i.on} />);')).toBe(true);
    expect(
      planted('const c = <>\n<button aria-pressed={a} />\n<button aria-pressed={b} />\n</>;')
    ).toBe(true);
    expect(planted('const c = <button aria-pressed={a} />;')).toBe(false);
  });
});
