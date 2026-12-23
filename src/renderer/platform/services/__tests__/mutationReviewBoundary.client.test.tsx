/**
 * A review dialog that fails to draw answers Back, so its caller settles and the draft stays.
 */
import {
  MutationReviewProvider,
  useMutationReview
} from '@renderer/features/modals/prompts/mutationReview';
import type { MutationReviewView } from '@renderer/platform/services/mutationReview';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/features/modals/prompts/mutationReview/mutationReviewDialog', () => ({
  MutationReviewDialog: () => {
    throw new Error('the dialog chunk is broken');
  }
}));

const VIEW: MutationReviewView = {
  relation: 'sales.orders',
  database: 'shop',
  connectionName: 'Analytics',
  counts: { updates: 1, deletes: 0, inserts: 0 },
  expiresAt: Date.now() + 60_000,
  providerId: 'postgresql',
  transaction: true,
  changes: [],
  statements: []
};

describe('the review boundary', () => {
  it('a dialog that throws answers back', async () => {
    const answered = vi.fn();
    const Harness = () => {
      const show = useMutationReview();
      return (
        <button type="button" onClick={() => void show(VIEW).then(answered)}>
          open
        </button>
      );
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <MutationReviewProvider>
        <Harness />
      </MutationReviewProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'open' }));
    });
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith('back'));
  });
});
