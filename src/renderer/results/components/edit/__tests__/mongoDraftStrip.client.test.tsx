/**
 * The band of a MongoDB result's staged edits and the line of its last apply: the shared band with
 * MongoDB's count, Discard, Review and Apply; Applying and Stop while the apply runs; a stale draft
 * offers only Copy draft and Discard; the outcome line with each change's status.
 */
import { signal } from '@kontsedal/olas-core';
import { MongoDraftStrip } from '@renderer/results/components/edit/mongoDraftStrip';
import type { StagedApplyOutcome } from '@renderer/results/resultViewer.stagedApply';
import {
  STALE_MONGO_DRAFT_TEXT,
  UNKNOWN_MONGO_DRAFT_TEXT
} from '@renderer/results/resultViewer.staging';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

function staging(count: number, staleText?: string) {
  return {
    count: signal(count),
    staleText: signal<string | undefined>(staleText),
    busy: signal(false),
    copyDraft: vi.fn(async () => {}),
    discard: vi.fn()
  };
}

function apply(
  flow: 'idle' | 'reviewing' | 'applying' = 'idle',
  outcome: StagedApplyOutcome | null = null
) {
  return {
    flow: signal(flow),
    outcome: signal(outcome),
    review: vi.fn(async () => {}),
    applyNow: vi.fn(async () => {}),
    stop: vi.fn(),
    dismissOutcome: vi.fn()
  };
}

describe('MongoDraftStrip', () => {
  it('draws nothing while the draft holds no change and no apply ran', () => {
    render(<MongoDraftStrip staging={staging(0)} apply={apply()} />);
    expect(screen.queryByTestId('draft-strip')).toBeNull();
    expect(screen.queryByTestId('apply-outcome')).toBeNull();
  });

  it('counts the changes and offers Discard, Review and Apply, as the SQL band', () => {
    const s = staging(2);
    const a = apply();
    render(<MongoDraftStrip staging={s} apply={a} />);
    expect(screen.getByTestId('draft-strip')).toHaveTextContent('2 pending changes');
    expect(screen.getByTestId('draft-apply')).toHaveTextContent('Apply 2 changes');
    // Copy draft is for a draft that cannot be applied as it is.
    expect(screen.queryByTestId('draft-copy')).toBeNull();
    fireEvent.click(screen.getByTestId('draft-review'));
    fireEvent.click(screen.getByTestId('draft-apply'));
    fireEvent.click(screen.getByTestId('draft-discard'));
    expect(a.review).toHaveBeenCalledOnce();
    expect(a.applyNow).toHaveBeenCalledOnce();
    expect(s.discard).toHaveBeenCalledOnce();
  });

  it('says Applying and offers Stop while the apply runs', () => {
    const a = apply('applying');
    render(<MongoDraftStrip staging={staging(1)} apply={a} />);
    expect(screen.getByTestId('apply-state')).toHaveTextContent('Applying');
    expect(screen.queryByTestId('draft-apply')).toBeNull();
    fireEvent.click(screen.getByTestId('apply-stop'));
    expect(a.stop).toHaveBeenCalledOnce();
  });

  it('a stale draft says why and offers only Copy draft and Discard', () => {
    const s = staging(1, STALE_MONGO_DRAFT_TEXT);
    render(<MongoDraftStrip staging={s} apply={apply()} />);
    expect(screen.getByTestId('draft-strip')).toHaveTextContent('1 pending change');
    expect(screen.getByTestId('draft-strip')).toHaveTextContent(STALE_MONGO_DRAFT_TEXT);
    expect(screen.queryByTestId('draft-review')).toBeNull();
    expect(screen.queryByTestId('draft-apply')).toBeNull();
    fireEvent.click(screen.getByTestId('draft-copy'));
    expect(s.copyDraft).toHaveBeenCalledOnce();
  });

  it('all applied: one line, which stays after the draft emptied, until Dismiss', () => {
    const a = apply('idle', { kind: 'applied', count: 3 });
    render(<MongoDraftStrip staging={staging(0)} apply={a} />);
    expect(screen.getByTestId('apply-outcome')).toHaveTextContent('3 changes applied.');
    fireEvent.click(screen.getByText('Dismiss'));
    expect(a.dismissOutcome).toHaveBeenCalledOnce();
  });

  it('a partial outcome lists each change with its status and reason', () => {
    const text = 'Write outcome unknown for 1 change. Check the documents before a new apply.';
    const outcome: StagedApplyOutcome = {
      kind: 'partial',
      text,
      unknown: true,
      partial: {
        message: text,
        notes: [],
        changes: [
          { changeIndex: 0, kind: 'delete', status: 'applied', detail: null, target: '"a"' },
          {
            changeIndex: 1,
            kind: 'update',
            status: 'not-applied',
            detail: 'Another client changed the document, or it is gone.',
            target: '"b"'
          },
          { changeIndex: 2, kind: 'update', status: 'unknown', detail: 'timeout', target: '"c"' }
        ]
      }
    };
    render(
      <MongoDraftStrip
        staging={staging(2, UNKNOWN_MONGO_DRAFT_TEXT)}
        apply={apply('idle', outcome)}
      />
    );
    expect(screen.getByTestId('apply-outcome')).toHaveTextContent(text);
    expect(screen.getByTestId('apply-partial')).toHaveTextContent(
      'Each change: 1 applied, 1 not applied, 1 unknown'
    );
    expect(screen.getByTestId('apply-change 1')).toHaveTextContent('Another client changed');
    expect(screen.getByTestId('draft-strip')).toHaveTextContent(UNKNOWN_MONGO_DRAFT_TEXT);
  });
});
