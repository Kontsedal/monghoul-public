import type { ImportIntoCollectionController } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  'aria-label'?: string;
  disabled?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}

interface FilePickerProbeProps {
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
}

interface MongoOptionsProbeProps {
  hideTypeInference: boolean;
  onWriteStrategyChange: (value: never) => void;
  onStopOnErrorChange: (value: boolean) => void;
  onTypeInferenceChange: (value: boolean) => void;
}

interface CsvOptionsProbeProps {
  delimiter: string;
  hasHeader: boolean;
  onDelimiterChange: (value: string) => void;
  onHasHeaderChange: (value: boolean) => void;
}

interface ProgressProbeProps {
  progress: number;
  description?: string;
  compact?: boolean;
}

const mocks = vi.hoisted(() => ({
  selectProps: null as SelectProbeProps | null,
  filePickerProps: null as FilePickerProbeProps | null,
  mongoOptionsProps: null as MongoOptionsProbeProps | null,
  csvOptionsProps: null as CsvOptionsProbeProps | null,
  progressProps: null as ProgressProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-testid': 'modal', 'data-title': title }, children)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selectProps = props;
    return React.createElement(
      'select',
      {
        'aria-label': props['aria-label'],
        disabled: props.disabled,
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
        'aria-label': 'File location',
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.value)
      }),
      React.createElement('button', { type: 'button', onClick: props.onBrowse }, 'Browse')
    );
  }
}));

vi.mock('@renderer/features/modals/dataTransfer/components/mongodbImportOptions', () => ({
  MongoDBImportOptions: (props: MongoOptionsProbeProps) => {
    mocks.mongoOptionsProps = props;
    return React.createElement('div', { 'data-testid': 'mongo-options' });
  }
}));

vi.mock('@renderer/features/modals/dataTransfer/components/csvOptions', () => ({
  CSVOptions: (props: CsvOptionsProbeProps) => {
    mocks.csvOptionsProps = props;
    return React.createElement('div', { 'data-testid': 'csv-options' });
  }
}));

vi.mock('@renderer/primitives/feedback/progressBar', () => ({
  ProgressBar: (props: ProgressProbeProps) => {
    mocks.progressProps = props;
    return React.createElement('div', { 'data-testid': 'import-progress' }, props.description);
  }
}));

import type { RedisImportView } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { ImportIntoCollectionView } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.view';

function makeController(
  overrides: Partial<ImportIntoCollectionController> = {}
): ImportIntoCollectionController {
  return {
    connectionName: 'Production',
    dbName: 'sales',
    collectionName: 'orders',
    format: 'json',
    onFormatChange: vi.fn(),
    filePath: '',
    setFilePath: vi.fn(),
    browseFile: vi.fn(),
    writeStrategy: 'insert',
    setWriteStrategy: vi.fn(),
    stopOnError: false,
    setStopOnError: vi.fn(),
    typeInference: true,
    setTypeInference: vi.fn(),
    csvDelimiter: ',',
    setCsvDelimiter: vi.fn(),
    csvHasHeader: true,
    setCsvHasHeader: vi.fn(),
    isImporting: false,
    importProgress: null,
    cancel: vi.fn(),
    inputsLocked: false,
    canImport: false,
    handleImport: vi.fn(),
    modalId: 'import-into-collection',
    closeModal: vi.fn(),
    sql: null,
    redis: null,
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectProps = null;
  mocks.filePickerProps = null;
  mocks.mongoOptionsProps = null;
  mocks.csvOptionsProps = null;
  mocks.progressProps = null;
});

describe('ImportIntoCollectionView', () => {
  it('wires the idle JSON form and exposes an accessible format selector', () => {
    const controller = makeController();
    render(<ImportIntoCollectionView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Import Collection');
    expect(screen.getByText('Production')).toBeInTheDocument();
    expect(screen.getByText('sales')).toBeInTheDocument();
    expect(screen.getByText('orders')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Excel Files (.xlsx, .xls)' })).toBeInTheDocument();
    expect(mocks.mongoOptionsProps?.hideTypeInference).toBe(true);
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'File format' }), {
      target: { value: 'csv' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'File location' }), {
      target: { value: 'orders.json' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    mocks.mongoOptionsProps!.onWriteStrategyChange('upsert' as never);
    mocks.mongoOptionsProps!.onStopOnErrorChange(true);
    mocks.mongoOptionsProps!.onTypeInferenceChange(false);

    expect(controller.onFormatChange).toHaveBeenCalledWith('csv');
    expect(controller.setFilePath).toHaveBeenCalledWith('orders.json');
    expect(controller.browseFile).toHaveBeenCalledOnce();
    expect(controller.setWriteStrategy).toHaveBeenCalledWith('upsert');
    expect(controller.setStopOnError).toHaveBeenCalledWith(true);
    expect(controller.setTypeInference).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: /Start Import/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('import-into-collection');
  });

  it('renders CSV options, forwards edits, and starts a valid import', () => {
    const controller = makeController({ format: 'csv', canImport: true });
    render(<ImportIntoCollectionView controller={controller} />);

    expect(screen.getByTestId('csv-options')).toBeInTheDocument();
    expect(mocks.mongoOptionsProps?.hideTypeInference).toBe(false);
    expect(mocks.csvOptionsProps).toMatchObject({ delimiter: ',', hasHeader: true });
    mocks.csvOptionsProps!.onDelimiterChange(';');
    mocks.csvOptionsProps!.onHasHeaderChange(false);
    fireEvent.click(screen.getByRole('button', { name: /Start Import/ }));

    expect(controller.setCsvDelimiter).toHaveBeenCalledWith(';');
    expect(controller.setCsvHasHeader).toHaveBeenCalledWith(false);
    expect(controller.handleImport).toHaveBeenCalledOnce();
  });

  it('renders progress and routes cancellation while importing', () => {
    const controller = makeController({
      isImporting: true,
      importProgress: { progress: 72, description: 'Imported 720 documents' } as never
    });
    render(<ImportIntoCollectionView controller={controller} />);

    expect(screen.getByTestId('import-progress')).toHaveTextContent('Imported 720 documents');
    expect(mocks.progressProps).toMatchObject({ progress: 72, compact: true });
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });

  it('keeps cancellation available before import progress arrives', () => {
    const controller = makeController({ isImporting: true, importProgress: null, format: 'excel' });
    render(<ImportIntoCollectionView controller={controller} />);

    expect(screen.queryByTestId('import-progress')).not.toBeInTheDocument();
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });

  describe('on a Redis database', () => {
    const redis = (over: Partial<RedisImportView> = {}): RedisImportView => ({
      database: 9,
      previewLoading: false,
      previewError: null,
      preview: {
        fileName: 'sessions-db0.jsonl',
        bytes: 48_213,
        server: 'redis',
        database: 0,
        keys: 120,
        ended: 'complete',
        sample: [
          { key: 'session:42', type: 'hash', ttlMs: '1792000' },
          { key: 'user:1', type: 'hash', ttlMs: null }
        ],
        write: 'allowed',
        writeProtected: false
      },
      problem: null,
      preparing: false,
      ...over
    });
    const redisController = (over: Partial<RedisImportView> = {}) =>
      makeController({
        connectionName: 'Sessions',
        dbName: '9',
        collectionName: 'db9',
        redis: redis(over)
      });

    it('names the database once, and labels the first keys with their TTL at export', () => {
      render(<ImportIntoCollectionView controller={redisController()} />);
      expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Import Keys');
      expect(screen.getAllByText('db9')).toHaveLength(1);
      expect(screen.queryByText('9')).not.toBeInTheDocument();
      // The label names the list, and a key is not cut.
      const list = screen.getByRole('list', { name: 'First keys in the file' });
      expect(list.querySelector('.truncate')).toBeNull();
      expect(screen.getByText('hash, TTL 29m 52s at export')).toBeInTheDocument();
      expect(screen.getByText('hash, no TTL')).toBeInTheDocument();
      expect(screen.getByText(/Each key is written whole, in one transaction/)).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Keys that exist' })).not.toBeDisabled();
    });

    it('a read-only connection turns the mode off and puts the refusal last, above Start', () => {
      render(
        <ImportIntoCollectionView
          controller={{
            ...redisController({ problem: 'This connection is read-only.' }),
            // A restored Replace still shows no warning when the mode is off.
            writeStrategy: 'upsert'
          }}
        />
      );
      expect(screen.getByRole('combobox', { name: 'Keys that exist' })).toBeDisabled();
      expect(screen.queryByText(/are deleted and written again/)).not.toBeInTheDocument();
      const refusal = screen.getByRole('alert');
      const notes = screen.getByText('How it works:');
      expect(
        notes.compareDocumentPosition(refusal) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });
  });
});
