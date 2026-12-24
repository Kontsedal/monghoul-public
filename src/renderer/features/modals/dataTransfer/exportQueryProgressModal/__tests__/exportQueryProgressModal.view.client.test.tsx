import type { ExportQueryProgressController } from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, size, children }: { title: string; size: string; children: React.ReactNode }) =>
    React.createElement(
      'section',
      { 'data-testid': 'modal', 'data-title': title, 'data-size': size },
      children
    )
}));

import { ExportQueryProgressView } from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.view';

function makeController(
  overrides: Partial<ExportQueryProgressController> = {}
): ExportQueryProgressController {
  return {
    modalId: 'export-progress',
    closeModal: vi.fn(),
    format: 'csv',
    formatLabel: 'CSV',
    filePath: 'C:\\exports\\orders.csv',
    isRunning: true,
    progress: null,
    cancel: vi.fn(),
    ...overrides
  };
}

describe('ExportQueryProgressView', () => {
  it('renders the starting state and allows the running export to be cancelled', () => {
    const controller = makeController();
    render(<ExportQueryProgressView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Export Query Results');
    expect(screen.getByText('Streaming query results to CSV')).toBeInTheDocument();
    expect(screen.getByTitle('C:\\exports\\orders.csv')).toBeInTheDocument();
    expect(screen.getByText('Starting export…')).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
  });

  it('shows server progress, clamps a running task below completion, and preserves its description', () => {
    const controller = makeController({
      format: 'xlsx',
      formatLabel: 'XLSX',
      progress: { progress: 150, description: 'Exported 12,000 documents' } as never
    });
    const { rerender } = render(<ExportQueryProgressView controller={controller} />);

    expect(screen.getByText('Streaming query results to XLSX')).toBeInTheDocument();
    expect(screen.getByText('Exported 12,000 documents')).toBeInTheDocument();
    expect(screen.getByText('99%')).toBeInTheDocument();

    rerender(
      <ExportQueryProgressView
        controller={makeController({
          progress: { progress: -20, description: 'Waiting' } as never
        })}
      />
    );
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();
  });

  // `Close`, not `Cancel`: once the export has ended there is nothing left to cancel.
  it('shows a true completed state, removes cancellation, and closes from the footer', () => {
    const controller = makeController({
      isRunning: false,
      progress: { progress: 100, description: 'Export complete' } as never
    });
    render(<ExportQueryProgressView controller={controller} />);

    expect(screen.getByText('Export complete')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel Export' })).not.toBeInTheDocument();
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toBeEnabled();
    fireEvent.click(close);
    expect(controller.closeModal).toHaveBeenCalledWith('export-progress');
  });
});
