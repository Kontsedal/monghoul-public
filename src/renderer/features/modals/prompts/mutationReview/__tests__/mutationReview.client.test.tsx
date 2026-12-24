/**
 * `MutationReviewProvider`: the review of a grid batch: the table and the connection, then how it
 * runs; links to each group; one group per kind in the server's order; an update's Before and
 * After, nothing struck; a delete's row values; a keyword in italics, apart from the text `NULL`;
 * the SQL and its typed parameters under a disclosure, with Copy and no row version text; "Valid
 * until", `Apply N changes` and `Back`; `Review again` once the preview has ended. The dialog loads
 * only while a review is open.
 */
import {
  MutationReviewProvider,
  useCloseMutationReview,
  useMutationReview
} from '@renderer/features/modals/prompts/mutationReview';
import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The dialog is `lazy` (`mutationReview/index.tsx`). Its module is loaded once here: a case's
 * `findByTestId` waits 1 s, and the first transform of the module took longer on a loaded machine.
 */
beforeAll(async () => {
  await import('@renderer/features/modals/prompts/mutationReview/mutationReviewDialog');
}, 60_000);

// The Monaco diff pane loads with the window; here, the two texts it is given.
vi.mock('@renderer/features/modals/query/documentDiffModal/diffView', () => ({
  DiffView: ({ leftJSON, rightJSON }: { leftJSON: string; rightJSON: string }) => (
    <div>
      <pre data-testid="diff-left">{leftJSON}</pre>
      <pre data-testid="diff-right">{rightJSON}</pre>
    </div>
  )
}));

const VIEW: MutationReviewView = {
  relation: 'sales.orders',
  columns: [
    { name: 'id', type: 'integer' },
    { name: 'note', type: 'text' },
    { name: 'payload', type: 'jsonb' },
    { name: 'status', type: 'sales.order_status' },
    { name: 'untouched', type: 'text' }
  ],
  database: 'shop',
  connectionName: 'Analytics',
  counts: { updates: 2, deletes: 1, inserts: 1 },
  expiresAt: Date.now() + 60_000,
  providerId: 'postgresql',
  transaction: true,
  changes: [
    {
      changeIndex: 0,
      kind: 'delete',
      target: 'id = 2',
      cells: [],
      values: [
        { column: 'id', type: 'integer', value: { kind: 'value', text: '2' } },
        { column: 'note', type: 'text', value: { kind: 'null' } },
        { column: 'payload', type: 'jsonb', value: null }
      ]
    },
    {
      changeIndex: 1,
      kind: 'update',
      target: 'id = 1',
      cells: [
        {
          column: 'note',
          type: 'text',
          before: { kind: 'value', text: 'old' },
          after: { kind: 'value', text: 'new' }
        }
      ]
    },
    {
      changeIndex: 2,
      kind: 'update',
      target: 'id = 3',
      cells: [
        {
          column: 'note',
          type: 'text',
          before: { kind: 'value', text: 'NULL' },
          after: { kind: 'null' }
        }
      ]
    },
    {
      changeIndex: 3,
      kind: 'insert',
      target: 'New row',
      cells: [
        { column: 'status', type: 'sales.order_status', before: null, after: { kind: 'default' } }
      ]
    }
  ],
  statements: [
    {
      kind: 'delete',
      sql: 'DELETE FROM ONLY "sales"."orders" WHERE "id" OPERATOR(pg_catalog.=) $1::integer',
      parameters: [
        { index: 1, type: 'integer', text: '2' },
        { index: 2, type: 'pg_catalog.xid', text: null, version: true }
      ],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: 'UPDATE ONLY "sales"."orders" SET "note" = $1::text WHERE ...',
      parameters: [{ index: 1, type: 'text', text: 'new' }],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: 'UPDATE ONLY "sales"."orders" SET "note" = $1::text WHERE ...',
      parameters: [{ index: 1, type: 'text', text: null }],
      changeCount: 1
    },
    {
      kind: 'insert',
      sql: 'INSERT INTO "sales"."orders" ("status") VALUES (DEFAULT)',
      parameters: [],
      changeCount: 1
    }
  ]
};

const Harness = ({
  view,
  onChoice
}: {
  view: MutationReviewView;
  onChoice: (choice: MutationReviewChoice) => void;
}) => {
  const show = useMutationReview();
  return (
    <button type="button" onClick={() => void show(view).then(onChoice)}>
      open
    </button>
  );
};

async function open(view: MutationReviewView = VIEW) {
  cleanup();
  const onChoice = vi.fn();
  render(
    <MutationReviewProvider>
      <Harness view={view} onChoice={onChoice} />
    </MutationReviewProvider>
  );
  expect(screen.queryByTestId('mutation-review')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
  });
  return { onChoice, dialog: await screen.findByTestId('mutation-review') };
}

describe('the review of a grid batch', () => {
  it('names the table, its database, the connection and the counts, then one table in the server order', async () => {
    const { dialog } = await open();
    expect(dialog).toHaveTextContent('Review Changes');
    expect(within(dialog).getByTestId('review-summary')).toHaveTextContent(
      'sales.orders in shop on Analytics'
    );
    expect(within(dialog).getByTestId('review-execution')).toHaveTextContent(
      '4 changes in one transaction. Triggers or foreign keys can change other rows. Nothing is written until you apply.'
    );
    expect(within(dialog).getByTestId('review-counts')).toHaveTextContent(
      '1 delete · 2 updates · 1 insert · a deleted row shows its values from the loaded result'
    );
    const rows = within(within(dialog).getByTestId('review-table')).getAllByTestId(
      /^review-change /
    );
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'review-change 0',
      'review-change 1',
      'review-change 2',
      'review-change 3'
    ]);
  });

  it("shows a delete's row, an update's old and new value, and an insert's values in one table", async () => {
    const { dialog } = await open();
    const table = within(dialog).getByTestId('review-table');
    // The table's own columns in its order, less the ones no change touches.
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent)
    ).toEqual(['Change', 'Row', 'id', 'note', 'payload', 'status', 'Discard']);
    const deleted = within(table).getByTestId('review-change 0');
    expect(deleted).toHaveTextContent('Delete');
    expect(deleted).toHaveTextContent('id = 2');
    expect(deleted).toHaveTextContent('NULL');
    // A value the result did not hold says so.
    expect(deleted).toHaveTextContent('unavailable');
    const updated = within(table).getByTestId('review-cell 1 note');
    // A text is a SQL literal; the old value sits small above the new one.
    expect(within(updated).getByTestId('review-before')).toHaveTextContent("'old'");
    expect(within(updated).getByTestId('review-after')).toHaveTextContent("'new'");
    // The text `NULL` before, in quotes; the keyword NULL after, in italics.
    const nulled = within(table).getByTestId('review-cell 2 note');
    expect(within(nulled).getByTestId('review-before')).toHaveTextContent("'NULL'");
    expect(within(nulled).getByTestId('review-after').className).toContain('italic');
    // A cell the update does not change is empty.
    expect(within(table).getByTestId('review-change 1').children[2]).toHaveTextContent(/^$/);
    // An insert has no before, and is named by its place: New row 1.
    const inserted = within(table).getByTestId('review-change 3');
    expect(inserted).toHaveTextContent('New row 1');
    expect(within(inserted).queryByTestId('review-before')).toBeNull();
    expect(within(inserted).getByTestId('review-after')).toHaveTextContent('DEFAULT');
  });

  it('says a Before the result did not hold is unavailable, not empty', async () => {
    const { dialog } = await open({
      ...VIEW,
      changes: [
        {
          changeIndex: 0,
          kind: 'update',
          target: 'id = 1',
          cells: [
            { column: 'note', type: 'text', before: null, after: { kind: 'value', text: 'x' } }
          ]
        }
      ]
    });
    expect(within(dialog).getByTestId('review-before')).toHaveTextContent('unavailable');
    // One kind: no links.
    expect(within(dialog).queryAllByTestId(/^review-jump /)).toHaveLength(0);
  });

  it('says until when the review is valid beside Apply', async () => {
    const at = new Date(2026, 10, 6, 14, 32).getTime();
    const { dialog } = await open({ ...VIEW, expiresAt: Math.max(at, Date.now() + 60_000) });
    expect(within(dialog).getByTestId('review-valid-until')).toHaveTextContent(/^Valid until /);
  });

  it('folds the SQL and its typed parameters; a row version shows as such', async () => {
    const { dialog } = await open();
    const details = within(dialog).getByTestId('review-sql 0').closest('details');
    expect(details?.open).toBe(false);
    await act(async () => {
      fireEvent.click(within(dialog).getByText('SQL and parameters (4 statements)'));
    });
    expect(details?.open).toBe(true);
    expect(within(dialog).getByTestId('review-sql 0')).toHaveTextContent('DELETE FROM ONLY');
    // Parameter, Type, Value rows. The client never has a row version's text.
    const rows = within(within(dialog).getByTestId('review-parameters 0')).getAllByRole('row');
    expect(rows.map((r) => r.textContent)).toEqual([
      'ParameterTypeValue',
      '$1integer"2"',
      '$2pg_catalog.xidrow version'
    ]);
    expect(within(dialog).getByTestId('review-sql 1')).toHaveTextContent('UPDATE ONLY');
  });

  it('copies a statement exactly as it runs', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { dialog } = await open();
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-copy 0'));
    });
    expect(writeText).toHaveBeenCalledWith(VIEW.statements[0]!.sql);
  });

  it('Apply answers apply; Back and Escape answer back', async () => {
    const applied = await open();
    await act(async () => {
      fireEvent.click(within(applied.dialog).getByTestId('review-apply'));
    });
    expect(applied.onChoice).toHaveBeenCalledWith('apply');
    expect(screen.queryByTestId('mutation-review')).toBeNull();

    const back = await open();
    await act(async () => {
      fireEvent.click(within(back.dialog).getByRole('button', { name: 'Back' }));
    });
    expect(back.onChoice).toHaveBeenCalledWith('back');

    const escaped = await open();
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(escaped.onChoice).toHaveBeenCalledWith('back');
  });

  it('names the count on Apply, and an ended preview offers Review again', async () => {
    const live = await open();
    expect(within(live.dialog).getByTestId('review-apply')).toHaveTextContent('Apply 4 changes');
    const ended = await open({ ...VIEW, expiresAt: Date.now() - 1 });
    expect(within(ended.dialog).getByRole('alert')).toHaveTextContent('This review expired.');
    expect(within(ended.dialog).getByTestId('review-apply')).toHaveTextContent('Review again');
    await act(async () => {
      fireEvent.click(within(ended.dialog).getByTestId('review-apply'));
    });
    expect(ended.onChoice).toHaveBeenCalledWith('again');
  });

  it('a provider that unmounts with a review open answers back', async () => {
    const { onChoice } = await open();
    await act(async () => {
      cleanup();
    });
    expect(onChoice).toHaveBeenCalledWith('back');
  });
});

/** A ClickHouse batch: two stages, each of every change of its kind, with literals. */
const CLICKHOUSE_VIEW: MutationReviewView = {
  relation: 'events.accounts',
  database: 'events',
  connectionName: 'Events',
  counts: { updates: 2, deletes: 0, inserts: 1 },
  expiresAt: Date.now() + 60_000,
  providerId: 'clickhouse',
  transaction: false,
  changes: [
    {
      changeIndex: 0,
      kind: 'update',
      target: '`id` = 2',
      cells: [
        {
          column: 'name',
          type: 'String',
          before: { kind: 'value', text: 'Ada' },
          after: { kind: 'value', text: "Ada's" }
        },
        {
          column: 'score',
          type: 'Nullable(Decimal(9, 2))',
          before: { kind: 'value', text: '1.50' },
          after: { kind: 'value', text: '2.00' }
        }
      ]
    },
    {
      changeIndex: 1,
      kind: 'update',
      target: '`id` = 3',
      cells: [{ column: 'name', type: 'String', before: null, after: { kind: 'null' } }]
    },
    {
      changeIndex: 2,
      kind: 'insert',
      target: 'New row',
      cells: [{ column: 'id', type: 'UInt64', before: null, after: { kind: 'value', text: '7' } }]
    }
  ],
  statements: [
    {
      kind: 'update',
      sql: "ALTER TABLE `events`.`accounts` UPDATE `name` = 'Ada\\'s' WHERE `id` = 2, UPDATE `name` = NULL WHERE `id` = 3",
      parameters: [],
      changeCount: 2
    },
    {
      kind: 'insert',
      sql: 'INSERT INTO `events`.`accounts` (`id`) VALUES (7)',
      parameters: [],
      changeCount: 1
    }
  ]
};

describe('the review of a JSON cell edit', () => {
  const jsonView = (json: boolean): MutationReviewView => ({
    ...VIEW,
    changes: [
      {
        changeIndex: 0,
        kind: 'update',
        target: 'id = 1',
        cells: [
          {
            column: 'doc',
            type: 'jsonb',
            before: { kind: 'value', text: '{"a": 1, "b": {"c": 12345678901234567890}}' },
            after: { kind: 'value', text: '{"a": 1, "b": {"c": 12345678901234567891}}' },
            ...(json ? { json: true as const } : {})
          },
          {
            column: 'note',
            type: 'text',
            before: { kind: 'null' },
            after: { kind: 'value', text: 'x' }
          }
        ]
      }
    ]
  });

  it("Show Diff opens MongoDB's Document Diff window over the review, one member a line", async () => {
    const { dialog, onChoice } = await open(jsonView(true));
    // Only the JSON cell offers it.
    expect(within(dialog).getAllByTestId('review-diff')).toHaveLength(1);
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-diff'));
    });
    expect(await screen.findByText('Value Diff: doc')).toBeInTheDocument();
    const left = await screen.findByTestId('diff-left');
    // Every digit stays: the text is laid out, never parsed into numbers.
    expect(left.textContent).toBe('{\n  "a": 1,\n  "b": {\n    "c": 12345678901234567890\n  }\n}');
    expect(screen.getByTestId('diff-right').textContent).toContain('12345678901234567891');
    // Escape belongs to the diff window while it is open: the review stays and answers nothing.
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onChoice).not.toHaveBeenCalled();
    expect(screen.getByTestId('mutation-review')).toBeInTheDocument();
    const diffDialog = screen
      .getByText('Value Diff: doc')
      .closest('[role="dialog"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(diffDialog).getByRole('button', { name: 'Close modal' }));
    });
    expect(screen.queryByText('Value Diff: doc')).toBeNull();
    expect(screen.getByTestId('mutation-review')).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onChoice).toHaveBeenCalledWith('back');
  });

  it('a cell that is not JSON, or JSON with no old value, has no Show Diff', async () => {
    const { dialog } = await open(jsonView(false));
    expect(within(dialog).queryByTestId('review-diff')).toBeNull();
  });
});

describe('the review of a ClickHouse grid batch', () => {
  it('says that each stage commits on its own, and the race of a change to a loaded row', async () => {
    const { dialog } = await open(CLICKHOUSE_VIEW);
    expect(within(dialog).getByTestId('review-execution')).toHaveTextContent(
      '3 changes in 2 stages. Nothing is written until you apply.'
    );
    expect(within(dialog).getByTestId('review-execution')).not.toHaveTextContent('one transaction');
    // One box for the consequences; how Monghoul checks folds under it.
    const box = within(dialog).getByTestId('review-no-transaction');
    expect(box).toHaveTextContent('ClickHouse has no transactions');
    expect(box).toHaveTextContent('The stages commit one by one');
    expect(within(dialog).getByTestId('review-race')).toHaveTextContent(
      'ClickHouse cannot lock rows.'
    );
    expect(within(dialog).getByTestId('review-check').closest('details')?.open).toBe(false);
    expect(within(dialog).queryByTestId('review-large-table')).toBeNull();
  });

  it("writes a value as ClickHouse's literal: a backslash before a quote, a number bare", async () => {
    const { dialog } = await open(CLICKHOUSE_VIEW);
    const updated = within(dialog).getByTestId('review-change 0');
    const afters = within(updated).getAllByTestId('review-after');
    expect(afters[0]).toHaveTextContent("'Ada\\'s'");
    expect(afters[1]).toHaveTextContent(/^2\.00$/);
  });

  it('lists the stages in order, each with its kind and its count of rows', async () => {
    const { dialog } = await open(CLICKHOUSE_VIEW);
    await act(async () => {
      fireEvent.click(within(dialog).getByText('SQL (2 stages)'));
    });
    expect(within(dialog).getByTestId('review-stage 0')).toHaveTextContent(
      'Stage 1 of 2: Update 2 rows'
    );
    expect(within(dialog).getByTestId('review-stage 1')).toHaveTextContent(
      'Stage 2 of 2: Insert 1 row'
    );
    expect(within(dialog).getByTestId('review-sql 0')).toHaveTextContent('ALTER TABLE');
    expect(within(dialog).getByTestId('review-apply')).toHaveTextContent('Apply 3 changes');
  });

  it('a table over 10 GiB adds the note on the rewrite of its parts', async () => {
    const { dialog } = await open({ ...CLICKHOUSE_VIEW, largeTable: true });
    expect(within(dialog).getByTestId('review-large-table')).toHaveTextContent(
      'ClickHouse rewrites every data part that holds a changed row'
    );
  });

  it('row policies that could not be read add the risk note; none without the flag', async () => {
    const { dialog } = await open({ ...CLICKHOUSE_VIEW, rowPolicyUnread: true });
    expect(within(dialog).getByTestId('review-row-policy')).toHaveTextContent(
      'A row policy can hide rows from you'
    );
    cleanup();
    const plain = await open(CLICKHOUSE_VIEW);
    expect(within(plain.dialog).queryByTestId('review-row-policy')).toBeNull();
  });

  it('a batch of new rows only has no race note: no loaded row is changed', async () => {
    const { dialog } = await open({
      ...CLICKHOUSE_VIEW,
      changes: CLICKHOUSE_VIEW.changes.filter((change) => change.kind === 'insert')
    });
    expect(within(dialog).queryByTestId('review-race')).toBeNull();
  });
});

describe('the review of a grid batch, cut values and discarded rows', () => {
  it('a cut or bytes value shows as the grid shows it, not as unavailable', async () => {
    const { dialog } = await open({
      ...VIEW,
      changes: [
        {
          changeIndex: 0,
          kind: 'delete',
          target: 'id = 2',
          cells: [],
          values: [
            {
              column: 'doc',
              type: 'jsonb',
              value: null,
              preview: { text: '{"a": 1, "b"', cut: true }
            },
            { column: 'raw', type: 'bytea', value: null, preview: { text: '\\xff00', cut: false } }
          ]
        }
      ]
    });
    const row = within(dialog).getByTestId('review-change 0');
    expect(row).toHaveTextContent('{"a": 1, "b" … the start');
    expect(row).toHaveTextContent('\\xff00');
    expect(row).not.toHaveTextContent('unavailable');
  });

  it('a long value is one line in its cell, with its whole text as the title', async () => {
    const long = 'x'.repeat(300);
    const { dialog } = await open({
      ...VIEW,
      changes: [
        {
          changeIndex: 0,
          kind: 'insert',
          target: 'New row',
          cells: [
            { column: 'note', type: 'text', before: null, after: { kind: 'value', text: long } }
          ]
        }
      ]
    });
    const after = within(dialog).getByTestId('review-after');
    expect(after.className).toContain('truncate');
    expect(after).toHaveAttribute('title', `'${long}'`);
  });

  it('each row has Discard, which answers that change', async () => {
    const { dialog, onChoice } = await open();
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-discard 2'));
    });
    expect(onChoice).toHaveBeenCalledWith({ discard: 2 });
    // The dialog stays while the caller prepares the rest; the row has gone already.
    expect(screen.getByTestId('mutation-review')).toBe(dialog);
    expect(within(dialog).queryByTestId('review-discard 2')).toBeNull();
  });

  it('keeps the Row column in place while a wide table scrolls sideways', async () => {
    const { dialog } = await open();
    const rowHead = within(within(dialog).getByTestId('review-table')).getByRole('columnheader', {
      name: 'Row'
    });
    expect(rowHead.className).toContain('sticky');
  });
});

/**
 * A Discard must not close the dialog and open a new one for the re-prepared review: the dialog
 * would vanish for a server round trip and come back. The caller here is the real provider's: it
 * answers `{ discard }`, waits, and shows the rest, as `providerQuery.review.ts` does.
 */
describe('the review stays open while a discarded change is prepared again', () => {
  const rest: MutationReviewView = {
    ...VIEW,
    changes: VIEW.changes.filter((change) => change.changeIndex !== 2),
    counts: { ...VIEW.counts, updates: VIEW.counts.updates - 1 }
  };

  const Caller = ({ onDone }: { onDone: (choices: MutationReviewChoice[]) => void }) => {
    const show = useMutationReview();
    const close = useCloseMutationReview();
    const run = async () => {
      const choices: MutationReviewChoice[] = [];
      let next: MutationReviewView | null = VIEW;
      while (next) {
        const choice = await show(next);
        choices.push(choice);
        if (typeof choice !== 'object') break;
        // The server prepares the rest: a round trip the user waits through.
        await new Promise((resolve) => setTimeout(resolve, 30));
        next = choice.discard === 2 ? rest : null;
      }
      close();
      onDone(choices);
    };
    return (
      <button type="button" onClick={() => void run()}>
        open
      </button>
    );
  };

  async function start() {
    cleanup();
    const onDone = vi.fn();
    render(
      <MutationReviewProvider>
        <Caller onDone={onDone} />
      </MutationReviewProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'open' }));
    });
    return { onDone, dialog: await screen.findByTestId('mutation-review') };
  }

  it('keeps the same dialog through a Discard and the review that follows it', async () => {
    const { dialog } = await start();
    const removed: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) removed.push(...record.removedNodes);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-discard 2'));
    });
    // While the rest is prepared: the same dialog, the row gone, Apply waiting.
    expect(screen.getByTestId('mutation-review')).toBe(dialog);
    expect(within(dialog).queryByTestId('review-discard 2')).toBeNull();
    const apply = within(dialog).getByTestId('review-apply');
    expect(apply).toBeDisabled();
    expect(apply).toHaveTextContent('Updating...');
    expect(within(dialog).getByTestId('review-discard 1')).toBeDisabled();

    // The caller's round trip, then the rest: waited for, not timed, so a late timer still passes.
    await waitFor(() =>
      expect(within(dialog).getByTestId('review-apply')).toHaveTextContent('Apply 3 changes')
    );

    // The rest shows in the same dialog, and it never left the page.
    expect(screen.getByTestId('mutation-review')).toBe(dialog);
    expect(removed.some((node) => node === dialog || node.contains(dialog))).toBe(false);
    expect(within(dialog).getByTestId('review-apply')).toBeEnabled();
    expect(within(dialog).getByTestId('review-apply')).toHaveTextContent('Apply 3 changes');
    observer.disconnect();
  });

  it('closes when the caller has nothing more to show', async () => {
    const { dialog, onDone } = await start();
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-discard 0'));
    });
    expect(screen.getByTestId('mutation-review')).toBe(dialog);

    await waitFor(() => expect(onDone).toHaveBeenCalledWith([{ discard: 0 }]));
    expect(screen.queryByTestId('mutation-review')).toBeNull();
  });

  it('Back while it updates closes it, and the review on its way is not shown', async () => {
    const { dialog, onDone } = await start();
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('review-discard 2'));
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    });
    expect(screen.queryByTestId('mutation-review')).toBeNull();

    // The caller's round trip ends, and the review it was preparing is not shown.
    await waitFor(() => expect(onDone).toHaveBeenCalledWith([{ discard: 2 }, 'back']));
    expect(screen.queryByTestId('mutation-review')).toBeNull();
  });
});

/**
 * A MongoDB review in the same dialog: a hand-made view, until the window builds one. Its words are
 * document and Code, its box says each change is written on its own, a value shows its text with no
 * SQL literal, an absent field says so, and a review with no end shows no time.
 */
const MONGO_VIEW: MutationReviewView = {
  relation: 'orders',
  database: 'shop',
  connectionName: 'Local',
  counts: { updates: 1, deletes: 1, inserts: 0 },
  providerId: 'mongodb',
  transaction: false,
  changes: [
    {
      changeIndex: 0,
      kind: 'delete',
      target: 'ObjectId("64b000000000000000000001")',
      cells: [],
      values: [{ column: 'status', type: 'string', value: { kind: 'value', text: '"paid"' } }]
    },
    {
      changeIndex: 1,
      kind: 'update',
      target: 'ObjectId("64b000000000000000000002")',
      cells: [
        {
          column: 'status',
          type: 'string',
          before: { kind: 'value', text: "'paid'" },
          after: { kind: 'value', text: "'shipped'" }
        },
        {
          column: 'note',
          type: 'string',
          before: { kind: 'absent' },
          after: { kind: 'value', text: 'Ada' }
        }
      ]
    }
  ],
  statements: [
    {
      kind: 'delete',
      sql: 'db.getCollection("orders").deleteOne({ _id: ObjectId("64b000000000000000000001") })',
      parameters: [],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: 'db.getCollection("orders").updateOne({ _id: ObjectId("64b000000000000000000002") }, { $set: { status: "shipped" } })',
      parameters: [],
      changeCount: 1
    }
  ]
};

describe('the review of a MongoDB draft in the same dialog', () => {
  it('says documents, Code and statements, and that each change is written on its own', async () => {
    const { dialog } = await open(MONGO_VIEW);
    expect(within(dialog).getByTestId('review-execution')).toHaveTextContent(
      '2 changes in 2 statements. Nothing is written until you apply.'
    );
    const box = within(dialog).getByTestId('review-no-transaction');
    expect(box).toHaveTextContent('MongoDB writes each change on its own');
    expect(box).toHaveTextContent('Changes before a failure stay written.');
    expect(within(dialog).getByTestId('review-check')).toHaveTextContent(
      'Each update names the old values. A document that another client changed is not written.'
    );
    // ClickHouse's race is not MongoDB's.
    expect(within(dialog).queryByTestId('review-race')).toBeNull();
    expect(within(dialog).getByTestId('review-counts')).toHaveTextContent(
      'a deleted document shows its values'
    );
    expect(within(dialog).getByRole('columnheader', { name: 'Document' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Code (2 statements)'));
    });
    expect(within(dialog).getByTestId('review-stage 1')).toHaveTextContent(
      'Statement 2 of 2: Update 1 document'
    );
  });

  it('shows a value as its text, an absent field as absent, and no time with no end', async () => {
    const { dialog } = await open(MONGO_VIEW);
    const status = within(dialog).getByTestId('review-cell 1 status');
    expect(within(status).getByTestId('review-before')).toHaveTextContent("'paid'");
    expect(within(status).getByTestId('review-after')).toHaveTextContent("'shipped'");
    const note = within(dialog).getByTestId('review-cell 1 note');
    expect(within(note).getByTestId('review-before')).toHaveTextContent('absent');
    expect(within(note).getByTestId('review-after')).toHaveTextContent(/^Ada$/);
    expect(within(dialog).queryByTestId('review-valid-until')).toBeNull();
    expect(within(dialog).getByTestId('review-apply')).toHaveTextContent('Apply 2 changes');
  });
});
