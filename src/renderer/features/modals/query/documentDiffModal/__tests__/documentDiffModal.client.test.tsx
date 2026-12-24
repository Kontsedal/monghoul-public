/**
 * `DocumentDiffModal`. Everything below the Monaco pane is plain data handling, and every part of
 * it decides which two documents the user is comparing, the one thing a diff must not get wrong.
 *
 * Four pieces, none of which can fail loudly:
 *
 * 1. **The field union.** MongoDB documents in one result set do not share a shape, so the label
 *    picker has to offer the union of every document's keys: a field present on only the second
 *    document still has to be selectable. `_id` is forced first because it is the field a user
 *    reaches for, and the rest are alphabetical so the list does not reorder itself as the
 *    result set changes.
 * 2. **The label fallback.** A document whose chosen label field is missing, `null` or
 *    `undefined` falls back to its row number. Otherwise two documents would both be labelled
 *    with an empty string and the picker could not tell them apart.
 * 3. **The initial pair.** `min(1, max(0, length - 1))` works at both ends: with two or more
 *    documents it opens on 0 vs 1, and with exactly one it opens on 0 vs 0 rather than indexing
 *    past the end.
 * 4. **The swap** reads both values before writing either. Assigning left from right and then
 *    right from the left it just overwrote would leave both sides showing the same document.
 *
 * Monaco is mocked at the module boundary and echoes its three props into the DOM, so the JSON
 * each side is handed, and `renderSideBySide`, are assertable without a canvas. The real
 * `DiffView` is `lazy()` so it does not ship with the app shell; mocking the module it points at
 * keeps that arrangement intact and out of the test.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({
    title,
    headerExtra,
    children
  }: {
    title: string;
    headerExtra?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <section data-title={title}>
      <header>{headerExtra}</header>
      {children}
    </section>
  )
}));

/** The Monaco diff pane, reduced to the three props the modal computes for it. */
vi.mock('@renderer/features/modals/query/documentDiffModal/diffView', () => ({
  DiffView: ({
    leftJSON,
    rightJSON,
    renderSideBySide,
    partial
  }: {
    leftJSON: string;
    rightJSON: string;
    renderSideBySide: boolean;
    partial?: boolean;
  }) => (
    <div
      data-testid="diff"
      data-side-by-side={String(renderSideBySide)}
      data-partial={String(partial === true)}
    >
      <pre data-testid="diff-left">{leftJSON}</pre>
      <pre data-testid="diff-right">{rightJSON}</pre>
    </div>
  )
}));

import { DocumentDiffModal } from '@renderer/features/modals/query/documentDiffModal';

/** The observer callbacks currently attached, so a width change can be delivered on demand. */
let observerCallbacks: ResizeObserverCallback[] = [];

beforeAll(() => {
  // happy-dom has no ResizeObserver, and the width it would report has no layout behind it
  // anyway — the narrow/wide switch is driven explicitly instead.
  // A plain field, not a constructor parameter property: `erasableSyntaxOnly` is on.
  class FakeResizeObserver {
    callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observerCallbacks.push(callback);
    }
    observe() {}
    disconnect() {
      observerCallbacks = observerCallbacks.filter((cb) => cb !== this.callback);
    }
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

const resizeTo = (width: number) => {
  act(() => {
    for (const cb of observerCallbacks) {
      cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
    }
  });
};

const DOCS = [
  { _id: 'aaa', name: 'first', qty: 1 },
  { _id: 'bbb', name: 'second', qty: 2 },
  { _id: 'ccc', name: 'third', qty: 3 }
];

/** The three `Select`s, in DOM order: label field, left document, right document. */
const selects = () => screen.getAllByRole('combobox');
const labelSelect = () => selects()[0]!;
const leftSelect = () => selects()[1]!;
const rightSelect = () => selects()[2]!;

/** Opens a `Select` and clicks the option with the given name. */
const choose = (combobox: HTMLElement, optionName: string | RegExp) => {
  act(() => {
    fireEvent.click(combobox);
  });
  act(() => {
    fireEvent.click(screen.getByRole('option', { name: optionName }));
  });
};

/** The option labels a `Select` currently offers. */
const optionsOf = (combobox: HTMLElement) => {
  act(() => {
    fireEvent.click(combobox);
  });
  const labels = screen.getAllByRole('option').map((el) => el.textContent);
  act(() => {
    fireEvent.keyDown(combobox, { key: 'Escape' });
  });
  return labels;
};

/**
 * `DiffView` is `lazy()`, so the first render in this module suspends and paints the fallback
 * instead of the pane. Resolving it once here keeps every case below synchronous: a forgotten
 * `await` in a per-case version would fail as a missing element, not as anything about the diff.
 */
beforeAll(async () => {
  const view = render(<DocumentDiffModal documents={DOCS} />);
  await act(async () => {});
  view.unmount();
});

const left = () => screen.getByTestId('diff-left').textContent;
const right = () => screen.getByTestId('diff-right').textContent;

describe('DocumentDiffModal — which pair it opens on', () => {
  it('compares the first two documents', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    expect(left()).toBe(JSON.stringify(DOCS[0], null, 2));
    expect(right()).toBe(JSON.stringify(DOCS[1], null, 2));
  });

  it('compares a single document with itself rather than indexing past the end', () => {
    // `Math.min(1, Math.max(0, length - 1))`. With one document, index 1 does not exist, and
    // `JSON.stringify(undefined)` is `undefined` — a diff pane fed the literal string
    // "undefined" on one side.
    render(<DocumentDiffModal documents={[DOCS[0]!]} />);

    expect(left()).toBe(JSON.stringify(DOCS[0], null, 2));
    expect(right()).toBe(JSON.stringify(DOCS[0], null, 2));
  });

  it('survives being opened with no documents at all', () => {
    // The `Math.max(0, …)` half. An empty result set should render an empty diff, not throw
    // on a negative index while the modal is opening.
    expect(() => render(<DocumentDiffModal documents={[]} />)).not.toThrow();
  });
});

describe('DocumentDiffModal — picking the two sides', () => {
  it('swaps the two sides without collapsing them onto one document', () => {
    // Both values are read before either is written. Assigning left = right and then
    // right = left would leave both showing the same document — the failure that looks like
    // the diff going blank.
    render(<DocumentDiffModal documents={DOCS} />);

    act(() => {
      fireEvent.click(screen.getByTitle('Swap documents'));
    });

    expect(left()).toBe(JSON.stringify(DOCS[1], null, 2));
    expect(right()).toBe(JSON.stringify(DOCS[0], null, 2));
  });

  it('swaps back on a second press', () => {
    render(<DocumentDiffModal documents={DOCS} />);
    const swap = screen.getByTitle('Swap documents');

    act(() => {
      fireEvent.click(swap);
    });
    act(() => {
      fireEvent.click(swap);
    });

    expect(left()).toBe(JSON.stringify(DOCS[0], null, 2));
  });

  it('re-reads the document when a side is changed', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    choose(rightSelect(), 'ccc');

    expect(right()).toBe(JSON.stringify(DOCS[2], null, 2));
    expect(left()).toBe(JSON.stringify(DOCS[0], null, 2));
  });

  it('allows both sides to point at the same document', () => {
    // Not an error state: comparing a document with itself is how a user confirms which of two
    // near-identical rows they are looking at.
    render(<DocumentDiffModal documents={DOCS} />);

    choose(leftSelect(), 'bbb');

    expect(left()).toBe(right());
  });
});

describe('DocumentDiffModal — the label field picker', () => {
  it('offers the union of every document’s fields, not just the first one’s', () => {
    // Documents in one result set do not share a shape. A field that appears only on a later
    // document still has to be selectable, or it cannot be used as a label at all.
    render(
      <DocumentDiffModal
        documents={[
          { _id: 'a', shared: 1 },
          { _id: 'b', onlyOnSecond: 2 }
        ]}
      />
    );

    expect(optionsOf(labelSelect())).toEqual(['Row number', '_id', 'onlyOnSecond', 'shared']);
  });

  it('puts _id first and sorts the rest alphabetically', () => {
    // `_id` is what a user reaches for, and the alphabetical remainder keeps the list from
    // reordering itself as the result set changes.
    render(<DocumentDiffModal documents={[{ zebra: 1, apple: 2, _id: 'x', mango: 3 }]} />);

    expect(optionsOf(labelSelect())).toEqual(['Row number', '_id', 'apple', 'mango', 'zebra']);
  });

  it('offers Row number even for documents with no fields', () => {
    render(<DocumentDiffModal documents={[{}, {}]} />);

    expect(optionsOf(labelSelect())).toEqual(['Row number']);
  });

  it('labels the documents by _id to begin with', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    expect(optionsOf(leftSelect())).toEqual(['aaa', 'bbb', 'ccc']);
  });

  it('relabels both document pickers when the field changes', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    choose(labelSelect(), 'name');

    expect(optionsOf(leftSelect())).toEqual(['first', 'second', 'third']);
    expect(optionsOf(rightSelect())).toEqual(['first', 'second', 'third']);
  });

  it('falls back to row numbers on request', () => {
    // The `__row__` sentinel, which is not a field name — a result set whose documents have an
    // actual field called `__row__` would collide, but position is the one label that always
    // distinguishes two rows.
    render(<DocumentDiffModal documents={DOCS} />);

    choose(labelSelect(), 'Row number');

    expect(optionsOf(leftSelect())).toEqual(['Row 1', 'Row 2', 'Row 3']);
  });

  it('falls back to the row number for a document missing that field', () => {
    // Without the fallback the row would be labelled with an empty string, and two such rows
    // would be indistinguishable in the picker — which is exactly when a user needs the diff.
    render(
      <DocumentDiffModal
        documents={[{ _id: 'a', name: 'has one' }, { _id: 'b' }, { _id: 'c', name: 'also' }]}
      />
    );

    choose(labelSelect(), 'name');

    expect(optionsOf(leftSelect())).toEqual(['has one', 'Row 2', 'also']);
  });

  /*
   * Two documents can share an `_id` (comparing two versions of one document is why this modal has
   * a swap button), and any other label field collides far more easily. With both pickers reading
   * the same string, nothing on screen would say which two rows were picked.
   */
  it('disambiguates colliding picker labels, and only those', () => {
    render(
      <DocumentDiffModal
        documents={[
          { _id: 'a', status: 'shipped' },
          { _id: 'b', status: 'shipped' },
          { _id: 'c', status: 'delivered' }
        ]}
      />
    );

    choose(labelSelect(), 'status');

    // The two `shipped` rows say which row they are; `delivered` is unique and stays clean.
    expect(optionsOf(leftSelect())).toEqual(['shipped · Row 1', 'shipped · Row 2', 'delivered']);
  });

  it('leaves labels alone when they are already unique', () => {
    render(<DocumentDiffModal documents={[{ _id: 'a' }, { _id: 'b' }]} />);
    expect(optionsOf(leftSelect())).toEqual(['a', 'b']);
  });

  it('treats an explicit null the same as a missing field', () => {
    // `val === undefined || val === null`. A stored `null` is a real value in Mongo, but it
    // renders as nothing useful in a picker.
    render(
      <DocumentDiffModal
        documents={[
          { _id: 'a', label: null },
          { _id: 'b', label: 'set' }
        ]}
      />
    );

    choose(labelSelect(), 'label');

    expect(optionsOf(leftSelect())).toEqual(['Row 1', 'set']);
  });

  it('keeps a falsy-but-real value rather than falling back', () => {
    // The reason the check names both nullish values instead of testing truthiness: `0` and
    // `''` are values a document really holds, and a row labelled `0` is honest where `Row 1`
    // would be hiding the field's contents.
    render(
      <DocumentDiffModal
        documents={[
          { _id: 'a', qty: 0 },
          { _id: 'b', qty: 5 }
        ]}
      />
    );

    choose(labelSelect(), 'qty');

    expect(optionsOf(leftSelect())).toEqual(['0', '5']);
  });

  it('truncates a long label with an ellipsis', () => {
    // 48 characters plus `…`. An `_id` on a document with a long natural key would otherwise
    // push the picker wider than the modal.
    const long = 'x'.repeat(60);
    render(<DocumentDiffModal documents={[{ _id: long }, { _id: 'short' }]} />);

    expect(optionsOf(leftSelect())).toEqual([`${'x'.repeat(48)}…`, 'short']);
  });

  it('leaves a label of exactly 48 characters whole', () => {
    // The boundary is `> 48`, so a label that fits is not given a misleading ellipsis.
    const exact = 'y'.repeat(48);
    render(<DocumentDiffModal documents={[{ _id: exact }]} />);

    expect(optionsOf(leftSelect())).toEqual([exact]);
  });
});

describe('DocumentDiffModal — narrow layout', () => {
  it('starts side by side', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    expect(screen.getByTestId('diff')).toHaveAttribute('data-side-by-side', 'true');
  });

  it('stacks the two documents once the modal is narrower than 600px', () => {
    // A side-by-side diff in a 500px pane gives each document 250px, where every line wraps and
    // the comparison is unreadable. The inline view is the usable one at that width.
    render(<DocumentDiffModal documents={DOCS} />);

    resizeTo(500);

    expect(screen.getByTestId('diff')).toHaveAttribute('data-side-by-side', 'false');
  });

  it('goes back to side by side when there is room again', () => {
    render(<DocumentDiffModal documents={DOCS} />);
    resizeTo(500);

    resizeTo(900);

    expect(screen.getByTestId('diff')).toHaveAttribute('data-side-by-side', 'true');
  });

  it('treats exactly 600px as wide enough', () => {
    // The comparison is `< 600`, so the boundary width keeps the side-by-side view.
    render(<DocumentDiffModal documents={DOCS} />);

    resizeTo(600);

    expect(screen.getByTestId('diff')).toHaveAttribute('data-side-by-side', 'true');
  });
});

describe('DocumentDiffModal — the shell', () => {
  it('renders inside a Document Diff modal', () => {
    render(<DocumentDiffModal documents={DOCS} />);

    expect(document.querySelector('[data-title="Document Diff"]')).toBeInTheDocument();
  });

  it('puts the label picker in the header, away from the document pickers', () => {
    // `headerExtra` rather than the body: the label applies to both sides, so it does not
    // belong in the row where each side is chosen.
    render(<DocumentDiffModal documents={DOCS} />);

    const header = document.querySelector('header') as HTMLElement;
    expect(within(header).getAllByRole('combobox')).toHaveLength(1);
  });
});

describe("a SQL result's rows", () => {
  const ROWS = [
    {
      json: '{\n  "id": 9223372036854775807,\n  "name": "a"\n}',
      labels: { id: '9223372036854775807', name: 'a' }
    },
    { json: '{\n  "id": 2,\n  "name": "b"\n}', labels: { id: '2', name: 'b' } }
  ];
  const FIELDS = [
    { value: 'id', label: 'id' },
    { value: 'name', label: 'name' }
  ];

  it('is the Row Diff, labels each row by the key column, and shows the exact JSON', () => {
    const { container } = render(
      <DocumentDiffModal rows={ROWS} labelFields={FIELDS} defaultLabel="id" />
    );
    expect(container.querySelector('section')?.getAttribute('data-title')).toBe('Row Diff');
    expect(leftSelect()).toHaveTextContent('9223372036854775807');
    expect(rightSelect()).toHaveTextContent('2');
    expect(screen.getByTestId('diff-left').textContent).toBe(ROWS[0]!.json);
    expect(screen.getByTestId('diff-right').textContent).toBe(ROWS[1]!.json);
  });

  it('with no key column labels each row by its number', () => {
    render(<DocumentDiffModal rows={ROWS} labelFields={FIELDS} defaultLabel="__row__" />);
    expect(leftSelect()).toHaveTextContent('Row 1');
    expect(rightSelect()).toHaveTextContent('Row 2');
  });

  it('a row with a cut value makes the pane say the compare is partial', () => {
    const { unmount } = render(
      <DocumentDiffModal rows={ROWS} labelFields={FIELDS} defaultLabel="id" />
    );
    expect(screen.getByTestId('diff').getAttribute('data-partial')).toBe('false');
    unmount();
    const cut = [ROWS[0]!, { ...ROWS[1]!, cut: true }];
    render(<DocumentDiffModal rows={cut} labelFields={FIELDS} defaultLabel="id" />);
    expect(screen.getByTestId('diff').getAttribute('data-partial')).toBe('true');
  });
});
