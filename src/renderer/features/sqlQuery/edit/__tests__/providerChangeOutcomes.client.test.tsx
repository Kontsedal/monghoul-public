import { signal } from '@kontsedal/olas-core';
import type { ProviderMutation } from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import type {
  ApplyOutcome,
  ProviderReview
} from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { DraftStrip } from '@renderer/features/sqlQuery/resultArea/providerEditParts';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The outcome over the grid of a ClickHouse batch: a batch that ended in part says the server's
 * text and lists each change with its status, its row and its detail; a committed batch adds the
 * server's notices, such as the race.
 */

const RACE =
  'ClickHouse cannot lock rows. A row with the same key that another session added after the check was changed too.';

function mount(outcome: ApplyOutcome) {
  const mutation = {
    count: signal(0),
    expired: signal(false)
  } as unknown as ProviderMutation;
  const review = {
    outcome: signal<ApplyOutcome | null>(outcome),
    dismissOutcome: () => {}
  } as unknown as ProviderReview;
  render(<DraftStrip mutation={mutation} review={review} />);
}

afterEach(cleanup);

describe('the outcome of a ClickHouse batch', () => {
  it("a batch that ended in part: the server's text, then each change's status, row and detail", () => {
    mount({
      kind: 'unknown',
      partial: {
        message: 'Code: 497. Not enough privileges. Some changes may not be applied.',
        changes: [
          { changeIndex: 0, kind: 'delete', status: 'applied', detail: null, target: '`id` = 6' },
          {
            changeIndex: 1,
            kind: 'update',
            status: 'not-applied',
            detail: 'The server refused this stage before it started, so it changed nothing.',
            target: '`id` = 2'
          },
          {
            changeIndex: 2,
            kind: 'insert',
            status: 'unknown',
            detail: 'The read after the write failed, so the outcome of this change is not known.',
            target: 'New row'
          }
        ],
        notes: [RACE]
      }
    });
    expect(screen.getByTestId('apply-outcome')).toHaveTextContent(
      'Write outcome unknown. Code: 497. Not enough privileges. Some changes may not be applied.'
    );
    const list = screen.getByTestId('apply-partial');
    expect(list).toHaveTextContent('Each change: 1 applied, 1 not applied, 1 unknown');
    expect(within(list).getByTestId('apply-change 0')).toHaveTextContent('AppliedDelete`id` = 6');
    expect(within(list).getByTestId('apply-change 1')).toHaveTextContent(
      'Not appliedUpdate`id` = 2The server refused this stage'
    );
    expect(within(list).getByTestId('apply-change 2')).toHaveTextContent('UnknownInsertNew row');
    expect(within(list).getByTestId('apply-note')).toHaveTextContent(RACE);
  });

  it('a committed batch adds the race note; an unknown one with no statuses has no list', () => {
    mount({ kind: 'committed', count: '2', refreshed: true, notes: [RACE] });
    expect(screen.getByTestId('apply-outcome')).toHaveTextContent('2 changes committed.');
    expect(screen.getByTestId('apply-note')).toHaveTextContent(RACE);
    cleanup();
    mount({ kind: 'unknown' });
    expect(screen.getByTestId('apply-outcome')).toHaveTextContent(
      'Write outcome unknown. The commit was not confirmed'
    );
    expect(screen.queryByTestId('apply-partial')).toBeNull();
  });
});
