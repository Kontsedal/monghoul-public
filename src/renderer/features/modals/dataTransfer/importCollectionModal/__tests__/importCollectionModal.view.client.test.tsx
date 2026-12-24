import type { ImportCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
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
        'aria-label': 'File Format',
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
        'aria-label': 'File Location',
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

import { ImportCollectionView } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.view';

function makeController(
  overrides: Partial<ImportCollectionController> = {}
): ImportCollectionController {
  return {
    connectionName: 'Production',
    dbName: 'sales',
    format: 'json',
    onFormatChange: vi.fn(),
    filePath: '',
    setFilePath: vi.fn(),
    browseFile: vi.fn(),
    collectionName: '',
    setCollectionName: vi.fn(),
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
    handleImport: vi.fn(),
    canImport: false,
    modalId: 'import-collection',
    closeModal: vi.fn(),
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

describe('ImportCollectionView', () => {
  it('wires the idle JSON form and marks unavailable Excel support', () => {
    const controller = makeController();
    render(<ImportCollectionView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Import Collection');
    expect(screen.getByText('Production')).toBeInTheDocument();
    expect(screen.getByText('sales')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Excel Files (.xlsx, .xls)' })).toBeInTheDocument();
    expect(mocks.mongoOptionsProps?.hideTypeInference).toBe(true);
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'File Format' }), {
      target: { value: 'csv' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'File Location' }), {
      target: { value: 'orders.json' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    fireEvent.change(screen.getByPlaceholderText('Enter collection name...'), {
      target: { value: 'orders' }
    });
    expect(controller.onFormatChange).toHaveBeenCalledWith('csv');
    expect(controller.setFilePath).toHaveBeenCalledWith('orders.json');
    expect(controller.browseFile).toHaveBeenCalledTimes(1);
    expect(controller.setCollectionName).toHaveBeenCalledWith('orders');

    expect(screen.getByRole('button', { name: /Start Import/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('import-collection');
  });

  it('renders CSV options, forwards option changes, and starts a valid import', () => {
    const controller = makeController({ format: 'csv', canImport: true });
    render(<ImportCollectionView controller={controller} />);

    expect(screen.getByTestId('csv-options')).toBeInTheDocument();
    expect(mocks.csvOptionsProps).toMatchObject({ delimiter: ',', hasHeader: true });
    expect(mocks.mongoOptionsProps?.hideTypeInference).toBe(false);

    mocks.mongoOptionsProps!.onWriteStrategyChange('upsert' as never);
    mocks.mongoOptionsProps!.onStopOnErrorChange(true);
    mocks.mongoOptionsProps!.onTypeInferenceChange(false);
    mocks.csvOptionsProps!.onDelimiterChange(';');
    mocks.csvOptionsProps!.onHasHeaderChange(false);
    expect(controller.setWriteStrategy).toHaveBeenCalledWith('upsert');
    expect(controller.setStopOnError).toHaveBeenCalledWith(true);
    expect(controller.setTypeInference).toHaveBeenCalledWith(false);
    expect(controller.setCsvDelimiter).toHaveBeenCalledWith(';');
    expect(controller.setCsvHasHeader).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: /Start Import/ }));
    expect(controller.handleImport).toHaveBeenCalledTimes(1);
  });

  it('renders running progress and routes cancellation while locking modal close', () => {
    const controller = makeController({
      isImporting: true,
      importProgress: { progress: 45, description: 'Imported 450 documents' } as never
    });
    render(<ImportCollectionView controller={controller} />);

    expect(screen.getByTestId('import-progress')).toHaveTextContent('Imported 450 documents');
    expect(mocks.progressProps).toMatchObject({ progress: 45, compact: true });
    expect(screen.queryByRole('button', { name: /Start Import/ })).not.toBeInTheDocument();
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
  });

  it('keeps cancellation available while progress has not arrived yet', () => {
    const controller = makeController({ isImporting: true, importProgress: null, format: 'excel' });
    render(<ImportCollectionView controller={controller} />);

    expect(screen.queryByTestId('import-progress')).not.toBeInTheDocument();
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
  });
});
