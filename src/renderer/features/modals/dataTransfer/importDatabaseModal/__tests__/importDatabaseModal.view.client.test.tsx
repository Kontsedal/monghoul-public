import type { ImportDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.types';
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

interface MongoOptionsProbeProps {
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
  selects: [] as SelectProbeProps[],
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

import { ImportDatabaseView } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.view';

function makeController(
  overrides: Partial<ImportDatabaseController> = {}
): ImportDatabaseController {
  return {
    breadcrumbSegments: [{ label: 'Production' }, { label: 'sales', highlight: true }],
    dbName: 'sales',
    setDbName: vi.fn(),
    showDbSelector: true,
    availableDatabases: ['analytics', 'archive'],
    dirPath: '',
    setDirPath: vi.fn(),
    browseDirectory: vi.fn(),
    dirScan: undefined,
    format: 'json',
    setFormat: vi.fn(),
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
    modalId: 'import-database',
    closeModal: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selects = [];
  mocks.filePickerProps = null;
  mocks.mongoOptionsProps = null;
  mocks.csvOptionsProps = null;
  mocks.progressProps = null;
});

describe('ImportDatabaseView', () => {
  it('wires target, source, format, and import option controls', () => {
    const controller = makeController();
    render(<ImportDatabaseView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Import Database');
    expect(screen.getByText('Production')).toBeInTheDocument();
    expect(screen.getByText('sales')).toBeInTheDocument();
    expect(
      screen.getByText('Each file will be imported as a separate collection')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Database name' }), {
      target: { value: 'warehouse' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Existing database' }), {
      target: { value: 'archive' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'File format' }), {
      target: { value: 'csv' }
    });
    fireEvent.change(screen.getByPlaceholderText('Select a directory...'), {
      target: { value: 'C:\\imports' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    mocks.mongoOptionsProps!.onWriteStrategyChange('upsert' as never);
    mocks.mongoOptionsProps!.onStopOnErrorChange(true);
    mocks.mongoOptionsProps!.onTypeInferenceChange(false);

    expect(controller.setDbName).toHaveBeenNthCalledWith(1, 'warehouse');
    expect(controller.setDbName).toHaveBeenNthCalledWith(2, 'archive');
    expect(controller.setFormat).toHaveBeenCalledWith('csv');
    expect(controller.setDirPath).toHaveBeenCalledWith('C:\\imports');
    expect(controller.browseDirectory).toHaveBeenCalledOnce();
    expect(controller.setWriteStrategy).toHaveBeenCalledWith('upsert');
    expect(controller.setStopOnError).toHaveBeenCalledWith(true);
    expect(controller.setTypeInference).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: 'Start Import' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('import-database');
  });

  it('reports plural, singular, and empty directory scans and exposes CSV options', () => {
    const controller = makeController({
      availableDatabases: [],
      dirPath: 'C:\\imports',
      dirScan: { count: 2 },
      format: 'csv',
      canImport: true
    });
    const { rerender } = render(<ImportDatabaseView controller={controller} />);

    expect(screen.queryByRole('combobox', { name: 'Existing database' })).not.toBeInTheDocument();
    expect(screen.getByText('Found 2 files to import as collections')).toBeInTheDocument();
    expect(screen.getByTestId('csv-options')).toBeInTheDocument();
    expect(mocks.csvOptionsProps).toMatchObject({ delimiter: ',', hasHeader: true });
    mocks.csvOptionsProps!.onDelimiterChange(';');
    mocks.csvOptionsProps!.onHasHeaderChange(false);
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    expect(controller.setCsvDelimiter).toHaveBeenCalledWith(';');
    expect(controller.setCsvHasHeader).toHaveBeenCalledWith(false);
    expect(controller.handleImport).toHaveBeenCalledOnce();

    rerender(
      <ImportDatabaseView controller={makeController({ dirPath: 'x', dirScan: { count: 1 } })} />
    );
    expect(screen.getByText('Found 1 file to import as collection')).toBeInTheDocument();

    rerender(
      <ImportDatabaseView controller={makeController({ dirPath: 'x', dirScan: { count: 0 } })} />
    );
    expect(screen.getByText('No matching files found in this directory')).toBeInTheDocument();
  });

  it('hides target selection and renders running progress with cancellation', () => {
    const controller = makeController({
      showDbSelector: false,
      isImporting: true,
      importProgress: { progress: 38, description: 'Imported 3 collections' } as never
    });
    render(<ImportDatabaseView controller={controller} />);

    expect(screen.queryByRole('textbox', { name: 'Database name' })).not.toBeInTheDocument();
    expect(screen.getByTestId('import-progress')).toHaveTextContent('Imported 3 collections');
    expect(mocks.progressProps).toMatchObject({ progress: 38, compact: true });
    // One live control stops the run, and no disabled Cancel sits beside it.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });

  it('keeps cancellation available before progress arrives', () => {
    const controller = makeController({ isImporting: true, importProgress: null, format: 'excel' });
    render(<ImportDatabaseView controller={controller} />);

    expect(screen.queryByTestId('import-progress')).not.toBeInTheDocument();
    expect(screen.queryByTestId('csv-options')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Import' }));
    expect(controller.cancel).toHaveBeenCalledOnce();
  });
});
