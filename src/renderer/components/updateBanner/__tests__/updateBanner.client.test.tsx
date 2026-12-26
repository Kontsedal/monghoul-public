import { UpdateBanner } from '@renderer/components/updateBanner/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('UpdateBanner', () => {
  it('renders nothing without a version', () => {
    const { container } = render(<UpdateBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing for a version-less banner even mid-install', () => {
    const { container } = render(<UpdateBanner installing error="download failed" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows an available update with an Update button', () => {
    render(<UpdateBanner version="2.0.0" />);
    expect(screen.getByText(/v2\.0\.0 is available/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update & Restart' })).toBeInTheDocument();
  });

  it('offers the download page when the app cannot install the update', () => {
    render(<UpdateBanner version="2.0.0" manual />);
    expect(screen.getByRole('button', { name: 'Open Download Page' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update & Restart' })).toBeNull();
  });

  it('shows an error with a Retry button', () => {
    render(<UpdateBanner version="2.0.0" error="download failed" />);
    expect(screen.getByText('download failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('can be dismissed', () => {
    const { container } = render(<UpdateBanner version="2.0.0" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(container).toBeEmptyDOMElement();
  });

  it('comes back for a newer version found after a dismissal', () => {
    const { rerender } = render(<UpdateBanner version="2.0.0" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    rerender(<UpdateBanner version="2.0.1" />);

    expect(screen.getByText(/v2\.0\.1 is available/)).toBeInTheDocument();
  });

  it('shows an install started elsewhere after a dismissal, and its failure', () => {
    const { rerender } = render(<UpdateBanner version="2.0.0" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    rerender(<UpdateBanner version="2.0.0" installing />);
    expect(screen.getByText('Installing v2.0.0...')).toBeInTheDocument();

    rerender(<UpdateBanner version="2.0.0" error="Update failed: disk full" />);
    expect(screen.getByText('Update failed: disk full')).toBeInTheDocument();
  });

  it('offers no dismissal while installing', () => {
    render(<UpdateBanner version="2.0.0" installing />);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});
