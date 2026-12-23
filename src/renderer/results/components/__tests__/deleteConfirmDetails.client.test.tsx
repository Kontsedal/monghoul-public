import { DeleteConfirmDetails } from '@renderer/results/components/deleteConfirmDetails';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('DeleteConfirmDetails', () => {
  it('shows document previews, overflow count, and the write-protection warning', () => {
    const previews = ['ObjectId("first")', '{ email: "second@example.com" }'];
    render(<DeleteConfirmDetails idPreviews={previews} remaining={3} isProtected />);

    expect(screen.getByRole('list')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(previews[0]!);
    expect(items[0]).toHaveAttribute('title', previews[0]!);
    expect(items[1]).toHaveTextContent(previews[1]!);
    expect(items[1]).toHaveAttribute('title', previews[1]!);
    expect(screen.getByText('+ 3 more')).toBeInTheDocument();
    expect(screen.getByText(/This connection is write-protected/)).toHaveTextContent(
      'Confirming will bypass write protection for this action.'
    );
  });

  it('omits optional messages when there are no hidden documents or protection', () => {
    render(<DeleteConfirmDetails idPreviews={['plain-id']} remaining={0} isProtected={false} />);

    expect(screen.getByRole('listitem')).toHaveTextContent('plain-id');
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/write-protected/)).not.toBeInTheDocument();
    expect(DeleteConfirmDetails.displayName).toBe('DeleteConfirmDetails');
  });
});
