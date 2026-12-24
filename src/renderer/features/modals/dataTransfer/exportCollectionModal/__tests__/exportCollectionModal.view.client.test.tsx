import type { ExportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types';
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
  placeholder?: string;
}

/**
 * The props are a `format`-keyed union, so the format-specific callbacks arrive in a `json` or
 * `csv` bag, and only one bag exists at a time. This probe models both arms, and each case
 * asserts which one it got.
 */
interface ExportOptionsProbeProps {
  format: string;
  limit: string;
  filter: string;
  compress: boolean;
  onLimitChange: (value: string) => void;
  onFilterChange: (value: string) => void;
  onCompressChange: (value: boolean) => void;
  json?: {
    ejsonMode: string;
    onEjsonModeChange: (value: never) => void;
    jsonFormat: string;
    onJSONFormatChange: (value: never) => void;
    prettyPrint: boolean;
    onPrettyPrintChange: (value: boolean) => void;
  };
  csv?: {
    delimiter: string;
    onDelimiterChange: (value: string) => void;
    flattenArrays: boolean;
    onFlattenArraysChange: (value: boolean) => void;
    bom: boolean;
    onBomChange: (value: boolean) => void;
    onEscapeFormulasChange: (value: boolean) => void;
  };
}

interface ProgressProbeProps {
  progress: number;
  description?: string;
  compact?: boolean;
}

const mocks = vi.hoisted(() => ({
  selects: [] as SelectProbeProps[],
  filePickerProps: null as FilePickerProbeProps | null,
  exportOptionsProps: null as ExportOptionsProbeProps | null,
  progressProps: null as ProgressProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, size, children }: { title: string; size: string; children: React.ReactNode }) =>
    React.createElement(
      'section',
      { 'data-testid': 'modal', 'data-title': title, 'data-size': size },
      children
    )
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selects.push(props);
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
        value: props.value,
        placeholder: props.placeholder,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.value)
      }),
      React.createElement('button', { type: 'button', onClick: props.onBrowse }, 'Browse')
    );
  }
}));

vi.mock('@renderer/features/modals/dataTransfer/components/mongodbExportOptions', () => ({
  MongoDBExportOptions: (props: ExportOptionsProbeProps) => {
    mocks.exportOptionsProps = props;
    return React.createElement('div', { 'data-testid': 'export-options' });
  }
}));

vi.mock('@renderer/primitives/feedback/progressBar', () => ({
  ProgressBar: (props: ProgressProbeProps) => {
    mocks.progressProps = props;
    return React.createElement('div', { 'data-testid': 'export-progress' }, props.description);
  }
}));

import { ExportCollectionView } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.view';

function makeController(
  overrides: Partial<ExportCollectionController> = {}
): ExportCollectionController {
  return {
    modalId: 'export-collection',
    closeModal: vi.fn(),
    prefillTarget: undefined,
    connectionName: 'Production',
    dbName: 'sales',
    collectionName: 'orders',
    sqlEngine: null,
    redis: null,
    destination: 'json',
    handleDestinationChange: vi.fn(),
    filePath: '',
    setFilePath: vi.fn(),
    handleBrowseFile: vi.fn(),
    connectionOptions: [
      { value: 'staging', label: 'Staging' },
      { value: 'archive', label: 'Archive' }
    ],
    targetConnectionId: 'staging',
    setTargetConnectionId: vi.fn(),
    targetDatabaseOptions: [
      { value: 'sales-copy', label: 'sales-copy' },
      { value: 'warehouse', label: 'warehouse' }
    ],
    targetDbName: 'sales-copy',
    setTargetDbName: vi.fn(),
    targetCollectionName: 'orders-copy',
    setTargetCollectionName: vi.fn(),
    writeMode: 'insert',
    setWriteMode: vi.fn(),
    copyIndexes: false,
    handleToggleCopyIndexes: vi.fn(),
    ejsonMode: 'relaxed',
    setEjsonMode: vi.fn(),
    jsonFormat: 'array',
    setJSONFormat: vi.fn(),
    prettyPrint: false,
    setPrettyPrint: vi.fn(),
    compress: false,
    setCompress: vi.fn(),
    csvDelimiter: ',',
    setCsvDelimiter: vi.fn(),
    csvFlattenArrays: false,
    setCsvFlattenArrays: vi.fn(),
    csvBom: true,
    setCsvBom: vi.fn(),
    csvEscapeFormulas: false,
    setCsvEscapeFormulas: vi.fn(),
    limit: '',
    setLimit: vi.fn(),
    filter: '',
    setFilter: vi.fn(),
    isExporting: false,
    exportProgress: null,
    canExport: false,
    handleExport: vi.fn(),
    cancel: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selects = [];
  mocks.filePickerProps = null;
  mocks.exportOptionsProps = null;
  mocks.progressProps = null;
});

describe('ExportCollectionView', () => {
  it('wires the file-export form and all option callbacks', () => {
    const controller = makeController();
    render(<ExportCollectionView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Export Collection');
    expect(screen.getByTestId('modal')).toHaveAttribute('data-size', 'md');
    expect(screen.getByTestId('export-options')).toBeInTheDocument();
    // The JSON destination gets the `json` bag and not the `csv` one: the two are exclusive.
    expect(mocks.exportOptionsProps).toMatchObject({ format: 'json', limit: '', filter: '' });
    expect(mocks.exportOptionsProps!.json).toBeDefined();
    expect(mocks.exportOptionsProps!.csv).toBeUndefined();

    fireEvent.change(screen.getByRole('combobox', { name: 'Export destination' }), {
      target: { value: 'csv' }
    });
    fireEvent.change(screen.getByPlaceholderText('Select file location...'), {
      target: { value: 'C:\\exports\\orders.json' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    mocks.exportOptionsProps!.onLimitChange('500');
    mocks.exportOptionsProps!.onFilterChange('{"status":"paid"}');
    mocks.exportOptionsProps!.onCompressChange(true);
    mocks.exportOptionsProps!.json!.onEjsonModeChange('canonical' as never);
    mocks.exportOptionsProps!.json!.onJSONFormatChange('ndjson' as never);
    mocks.exportOptionsProps!.json!.onPrettyPrintChange(true);

    expect(controller.handleDestinationChange).toHaveBeenCalledWith('csv');
    expect(controller.setFilePath).toHaveBeenCalledWith('C:\\exports\\orders.json');
    expect(controller.handleBrowseFile).toHaveBeenCalledOnce();
    expect(controller.setLimit).toHaveBeenCalledWith('500');
    expect(controller.setFilter).toHaveBeenCalledWith('{"status":"paid"}');
    expect(controller.setCompress).toHaveBeenCalledWith(true);
    expect(controller.setEjsonMode).toHaveBeenCalledWith('canonical');
    expect(controller.setJSONFormat).toHaveBeenCalledWith('ndjson');
    expect(controller.setPrettyPrint).toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: 'Start Export' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('export-collection');
  });

  // The other arm of the union. The two bags are mutually exclusive by type, so each arm needs its
  // own render.
  it('hands a CSV export the csv bag and no json bag', () => {
    const controller = makeController({ destination: 'csv' });
    render(<ExportCollectionView controller={controller} />);

    expect(mocks.exportOptionsProps).toMatchObject({ format: 'csv' });
    expect(mocks.exportOptionsProps!.csv).toBeDefined();
    expect(mocks.exportOptionsProps!.json).toBeUndefined();

    mocks.exportOptionsProps!.csv!.onDelimiterChange(';');
    mocks.exportOptionsProps!.csv!.onFlattenArraysChange(true);
    // The BOM arrives ON, which is the default that fixes Excel; the control exists so a strict
    // downstream parser can be told otherwise.
    expect(mocks.exportOptionsProps!.csv!.bom).toBe(true);
    mocks.exportOptionsProps!.csv!.onBomChange(false);
    expect(controller.setCsvDelimiter).toHaveBeenCalledWith(';');
    expect(controller.setCsvFlattenArrays).toHaveBeenCalledWith(true);
    expect(controller.setCsvBom).toHaveBeenCalledWith(false);
    mocks.exportOptionsProps!.csv!.onEscapeFormulasChange(true);
    expect(controller.setCsvEscapeFormulas).toHaveBeenCalledWith(true);
  });

  it('wires copy targets, write mode, and the accessibly named indexes checkbox', () => {
    const controller = makeController({
      prefillTarget: { connectionId: 'staging', dbName: 'sales-copy' },
      destination: 'collection',
      copyIndexes: true,
      canExport: true
    });
    render(<ExportCollectionView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Copy Collection');
    expect(screen.queryByRole('combobox', { name: 'Export destination' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Select file location...')).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-options')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Target connection' }), {
      target: { value: 'archive' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Target database' }), {
      target: { value: 'warehouse' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Target collection' }), {
      target: { value: 'orders-archive' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Write mode' }), {
      target: { value: 'upsert' }
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Copy indexes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Copy' }));

    expect(controller.setTargetConnectionId).toHaveBeenCalledWith('archive');
    expect(controller.setTargetDbName).toHaveBeenCalledWith('warehouse');
    expect(controller.setTargetCollectionName).toHaveBeenCalledWith('orders-archive');
    expect(controller.setWriteMode).toHaveBeenCalledWith('upsert');
    expect(controller.handleToggleCopyIndexes).toHaveBeenCalledWith(false);
    expect(controller.handleExport).toHaveBeenCalledOnce();
  });

  it("a Redis database's Export keys shows its fields and one format, and no collection options", () => {
    const redis = {
      database: 3,
      pattern: 'user:*',
      setPattern: vi.fn(),
      patternError: 'The pattern is longer than 4 KiB. Use the console.',
      type: 'hash',
      setType: vi.fn(),
      typeOptions: [
        { value: '', label: 'Any type' },
        { value: 'hash', label: 'hash' }
      ],
      maxKeys: '',
      setMaxKeys: vi.fn(),
      maxKeysError: null,
      typeError: 'Export keys writes string, hash, list, set, zset, stream and JSON keys.'
    };
    const controller = makeController({ redis, canExport: true });
    render(<ExportCollectionView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Export Keys');
    expect(screen.getByText('db3')).toBeInTheDocument();
    expect(screen.queryByText('orders')).not.toBeInTheDocument();
    expect(screen.getByTestId('redis-export-format')).toHaveTextContent('JSON Lines (.jsonl)');
    // No format choice, no MongoDB options, no copy target.
    expect(screen.queryByRole('combobox', { name: 'Export destination' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-options')).not.toBeInTheDocument();
    expect(screen.queryByText('Target')).not.toBeInTheDocument();
    expect(screen.getByTestId('redis-export-note')).toHaveTextContent('Hash field expiry times');
    expect(screen.getByText(redis.patternError)).toBeInTheDocument();
    expect(screen.getByText(redis.typeError)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Key pattern' }), {
      target: { value: 'order:*' }
    });
    expect(redis.setPattern).toHaveBeenCalledWith('order:*');
    fireEvent.change(screen.getByRole('textbox', { name: 'Max keys' }), {
      target: { value: '50' }
    });
    expect(redis.setMaxKeys).toHaveBeenCalledWith('50');
    fireEvent.change(screen.getByRole('combobox', { name: 'Key type' }), { target: { value: '' } });
    expect(redis.setType).toHaveBeenCalledWith('');
    fireEvent.click(screen.getByRole('button', { name: 'Start Export' }));
    expect(controller.handleExport).toHaveBeenCalledOnce();
  });

  it('renders the destination labels and starts a valid file export', () => {
    const controller = makeController({ canExport: true });
    render(<ExportCollectionView controller={controller} />);

    expect(screen.getByRole('option', { name: 'Excel Files (.xlsx, .xls)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Another Collection' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start Export' }));
    expect(controller.handleExport).toHaveBeenCalledOnce();
  });

  it('renders progress and routes cancellation while exporting', () => {
    const controller = makeController({
      isExporting: true,
      exportProgress: { progress: 84, description: 'Exported 840 documents' } as never
    });
    render(<ExportCollectionView controller={controller} />);

    expect(screen.getByTestId('export-progress')).toHaveTextContent('Exported 840 documents');
    expect(mocks.progressProps).toMatchObject({ progress: 84, compact: true });
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });

  it('keeps cancellation available before progress arrives', () => {
    const controller = makeController({ isExporting: true, exportProgress: null });
    render(<ExportCollectionView controller={controller} />);

    expect(screen.queryByTestId('export-progress')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });
});
