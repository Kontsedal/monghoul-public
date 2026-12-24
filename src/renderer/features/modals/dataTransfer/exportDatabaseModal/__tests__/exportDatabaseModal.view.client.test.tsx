import type { ExportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}

interface FilePickerProbeProps {
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
}

interface ProgressProbeProps {
  progress: number;
  description?: string;
  compact?: boolean;
}

const mocks = vi.hoisted(() => ({
  selectProps: [] as SelectProbeProps[],
  filePickerProps: null as FilePickerProbeProps | null,
  progressProps: null as ProgressProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-testid': 'modal', 'data-title': title }, children)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selectProps.push(props);
    return React.createElement(
      'select',
      {
        'aria-label': props['aria-label'],
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('@renderer/primitives/form/fileLocationPicker', () => ({
  FileLocationPicker: (props: FilePickerProbeProps) => {
    mocks.filePickerProps = props;
    return React.createElement(
      'div',
      null,
      React.createElement('input', {
        'aria-label': 'Export directory',
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.value)
      }),
      React.createElement('button', { type: 'button', onClick: props.onBrowse }, 'Browse')
    );
  }
}));

vi.mock('@renderer/primitives/feedback/progressBar', () => ({
  ProgressBar: (props: ProgressProbeProps) => {
    mocks.progressProps = props;
    return React.createElement('div', { 'data-testid': 'export-progress' }, props.description);
  }
}));

import { ExportDatabaseView } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.view';

function makeController(
  overrides: Partial<ExportDatabaseController> = {}
): ExportDatabaseController {
  return {
    prefillTarget: undefined,
    connectionId: 'source-connection',
    dbName: 'sales',
    connectionName: 'Production',
    sqlEngine: null,
    sqlKinds: new Map(),
    tablesCapped: false,
    mode: 'files',
    setMode: vi.fn(),
    dirPath: '',
    setDirPath: vi.fn(),
    browseDirectory: vi.fn(),
    format: 'json',
    setFormat: vi.fn(),
    targetConnectionId: 'target-connection',
    setTargetConnectionId: vi.fn(),
    targetDbName: 'sales-copy',
    setTargetDbName: vi.fn(),
    connectionOptions: [
      { value: 'target-connection', label: 'Staging' },
      { value: 'archive-connection', label: 'Archive' }
    ],
    allCollectionNames: ['customers', 'invoices', 'orders', 'payments', 'products', 'returns'],
    filteredCollections: ['customers', 'orders'],
    selectedCollections: new Set(['customers']),
    collectionSearch: '',
    setCollectionSearch: vi.fn(),
    toggleCollection: vi.fn(),
    selectAll: vi.fn(),
    deselectAll: vi.fn(),
    allSelected: false,
    isExporting: false,
    exportProgress: null,
    canExport: false,
    handleExport: vi.fn(),
    cancel: vi.fn(),
    modalId: 'export-database',
    closeModal: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectProps = [];
  mocks.filePickerProps = null;
  mocks.progressProps = null;
});

describe('ExportDatabaseView', () => {
  it('wires collection and file export controls with accessible select names', () => {
    const controller = makeController();
    render(<ExportDatabaseView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Export Database');
    expect(screen.getByText('1 of 6 collections selected')).toBeInTheDocument();
    expect(screen.getByText('customers')).toBeInTheDocument();
    expect(screen.getByText('orders')).toBeInTheDocument();
    const customerRow = screen.getByText('customers').closest('label')!.parentElement!;
    fireEvent.mouseEnter(customerRow);
    fireEvent.mouseLeave(customerRow);

    fireEvent.change(screen.getByRole('combobox', { name: 'Export mode' }), {
      target: { value: 'database' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Export format' }), {
      target: { value: 'csv' }
    });
    fireEvent.change(screen.getByPlaceholderText('Search collections...'), {
      target: { value: 'ord' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'customers' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Export directory' }), {
      target: { value: 'C:\\exports' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));

    expect(controller.setMode).toHaveBeenCalledWith('database');
    expect(controller.setFormat).toHaveBeenCalledWith('csv');
    expect(controller.setCollectionSearch).toHaveBeenCalledWith('ord');
    expect(controller.selectAll).toHaveBeenCalledOnce();
    expect(controller.toggleCollection).toHaveBeenCalledWith('customers');
    expect(controller.setDirPath).toHaveBeenCalledWith('C:\\exports');
    expect(controller.browseDirectory).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Start Export' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('export-database');
  });

  it('renders copy mode, hides its mode selector, and delegates duplication controls', () => {
    const controller = makeController({
      prefillTarget: { connectionId: 'target-connection', dbName: 'sales-copy' },
      mode: 'database',
      allCollectionNames: ['orders'],
      filteredCollections: ['orders'],
      selectedCollections: new Set(['orders']),
      allSelected: true,
      canExport: true
    });
    render(<ExportDatabaseView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Copy Database');
    expect(screen.getByText('1 of 1 collection selected')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Export mode' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search collections...')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Deselect All' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Target connection' }), {
      target: { value: 'archive-connection' }
    });
    fireEvent.change(screen.getByPlaceholderText('Enter database name...'), {
      target: { value: 'sales-archive' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start Copy' }));

    expect(controller.deselectAll).toHaveBeenCalledOnce();
    expect(controller.setTargetConnectionId).toHaveBeenCalledWith('archive-connection');
    expect(controller.setTargetDbName).toHaveBeenCalledWith('sales-archive');
    expect(controller.handleExport).toHaveBeenCalledOnce();
  });

  it('shows empty collections and routes cancellation while an export is running', () => {
    const controller = makeController({
      allCollectionNames: [],
      filteredCollections: [],
      selectedCollections: new Set(),
      isExporting: true,
      exportProgress: { progress: 64, description: 'Exported 640 documents' } as never
    });
    render(<ExportDatabaseView controller={controller} />);

    expect(screen.getByText('No collections found in this database')).toBeInTheDocument();
    expect(screen.getByTestId('export-progress')).toHaveTextContent('Exported 640 documents');
    expect(mocks.progressProps).toMatchObject({ progress: 64, compact: true });
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });

  it('keeps running cancellation available before progress arrives', () => {
    const controller = makeController({ isExporting: true, exportProgress: null });
    render(<ExportDatabaseView controller={controller} />);

    expect(screen.queryByTestId('export-progress')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });
});
