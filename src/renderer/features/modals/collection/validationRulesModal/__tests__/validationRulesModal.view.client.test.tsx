import type { ValidationRulesController } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}

interface EditorProbeProps {
  value: string;
  onChange: (value: string) => void;
  language: string;
  readOnly: boolean;
  height: string;
}

interface FooterProbeProps {
  onCancel: () => void;
  cancelLabel: string;
  loading: boolean;
  leftContent?: React.ReactNode;
  children: React.ReactNode;
}

const mocks = vi.hoisted(() => ({
  selects: [] as SelectProbeProps[],
  editorProps: null as EditorProbeProps | null,
  footerProps: null as FooterProbeProps | null,
  breadcrumbSegments: [] as Array<{ label: string; highlight?: boolean }>
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('section', { 'aria-label': title }, children)
}));

vi.mock('@renderer/primitives/modal/modalContent', () => ({
  ModalContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'modal-content' }, children)
}));

vi.mock('@renderer/primitives/modal/modalBreadcrumb', () => ({
  ModalBreadcrumb: ({ segments }: { segments: Array<{ label: string; highlight?: boolean }> }) => {
    mocks.breadcrumbSegments = segments;
    return React.createElement('div', { 'data-testid': 'breadcrumbs' });
  }
}));

vi.mock('@renderer/primitives/modal/modalFooter', () => ({
  ModalFooter: (props: FooterProbeProps) => {
    mocks.footerProps = props;
    return React.createElement(
      'footer',
      null,
      props.leftContent,
      React.createElement('button', { type: 'button', onClick: props.onCancel }, props.cancelLabel),
      props.children
    );
  }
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

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({
    children,
    loading,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) =>
    React.createElement('button', { ...props, type: 'button', 'data-loading': loading }, children)
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('div', { role: 'alert' }, title, children)
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: (props: EditorProbeProps) => {
    mocks.editorProps = props;
    return React.createElement('div', { 'data-testid': 'validator-editor' }, props.value);
  }
}));

import { ValidationRulesView } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.view';

function makeController(
  overrides: Partial<ValidationRulesController> = {}
): ValidationRulesController {
  return {
    connectionName: 'Local Mongo',
    dbName: 'store',
    collectionName: 'orders',
    isLoading: false,
    isError: false,
    errorMessage: null,
    refetch: vi.fn(),
    queryData: null,
    validationLevel: 'strict',
    validationAction: 'error',
    validatorJSON: '',
    hasChanges: false,
    jsonError: null,
    hasValidator: false,
    isActive: false,
    isPending: false,
    handleLevelChange: vi.fn(),
    handleActionChange: vi.fn(),
    handleValidatorChange: vi.fn(),
    handleInsertTemplate: vi.fn(),
    handleSave: vi.fn(),
    handleRemove: vi.fn(),
    modalId: 'validation-1',
    closeModal: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selects = [];
  mocks.editorProps = null;
  mocks.footerProps = null;
  mocks.breadcrumbSegments = [];
});

describe('ValidationRulesView', () => {
  it('renders loading state and close-only footer behavior', () => {
    const controller = makeController({ isLoading: true });
    render(<ValidationRulesView controller={controller} />);

    expect(screen.getByRole('region', { name: 'Validation Rules' })).toBeInTheDocument();
    expect(screen.getByText('Loading validation rules...')).toBeInTheDocument();
    expect(screen.queryByText('Validation Active')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(mocks.breadcrumbSegments).toEqual([
      { label: 'Local Mongo' },
      { label: 'store' },
      { label: 'orders', highlight: true }
    ]);

    expect(mocks.footerProps).toMatchObject({ cancelLabel: 'Close', loading: false });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(controller.closeModal).toHaveBeenCalledWith('validation-1');
    expect(screen.getByTestId('validation-save-btn')).toBeDisabled();
  });

  it('shows an error and provides an accessible retry action', () => {
    const controller = makeController({
      isError: true,
      errorMessage: 'Network unavailable'
    });
    render(<ValidationRulesView controller={controller} />);

    expect(screen.getByText('No Validation Rules')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Error:Network unavailable');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry loading validation rules' });
    fireEvent.mouseEnter(retry);
    fireEvent.mouseLeave(retry);
    fireEvent.click(retry);
    expect(controller.refetch).toHaveBeenCalledOnce();
  });

  it('wires inactive settings, template insertion, editing, and saving', () => {
    const controller = makeController({ hasChanges: true });
    render(<ValidationRulesView controller={controller} />);

    expect(screen.getByText('No Validation Rules')).toBeInTheDocument();
    expect(screen.getByText('All inserts and updates must pass validation.')).toBeInTheDocument();
    expect(screen.getByText('Invalid documents are rejected.')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Validation level' }), {
      target: { value: 'moderate' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Validation action' }), {
      target: { value: 'warn' }
    });
    expect(controller.handleLevelChange).toHaveBeenCalledWith('moderate');
    expect(controller.handleActionChange).toHaveBeenCalledWith('warn');

    const template = screen.getByTestId('validation-jsonschema-btn');
    fireEvent.mouseEnter(template);
    fireEvent.mouseLeave(template);
    fireEvent.click(template);
    expect(controller.handleInsertTemplate).toHaveBeenCalledOnce();

    expect(mocks.editorProps).toMatchObject({
      value: '',
      language: 'json',
      readOnly: false,
      height: '100%'
    });
    mocks.editorProps!.onChange('{ valid: true }');
    expect(controller.handleValidatorChange).toHaveBeenCalledWith('{ valid: true }');

    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    const save = screen.getByTestId('validation-save-btn');
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(controller.handleSave).toHaveBeenCalledOnce();
  });

  it('renders active moderate/warn rules, removal, and disabled invalid JSON state', () => {
    const controller = makeController({
      queryData: { validationLevel: 'moderate' } as never,
      validationLevel: 'moderate',
      validationAction: 'warn',
      validatorJSON: '{ bad json',
      hasChanges: true,
      jsonError: 'Unexpected token',
      hasValidator: true,
      isActive: true,
      isPending: true
    });
    render(<ValidationRulesView controller={controller} />);

    expect(screen.getByText('Validation Active')).toBeInTheDocument();
    expect(screen.getByText('MODERATE')).toBeInTheDocument();
    expect(
      screen.getByText('Existing invalid documents are not re-validated on update.')
    ).toBeInTheDocument();
    expect(screen.getByText('Invalid documents are allowed with a warning.')).toBeInTheDocument();
    expect(screen.getByText('Unexpected token')).toBeInTheDocument();
    expect(screen.queryByTestId('validation-jsonschema-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('validation-remove-btn')).toBeDisabled();
    expect(screen.getByTestId('validation-save-btn')).toBeDisabled();
    expect(screen.getByTestId('validation-save-btn')).toHaveAttribute('data-loading', 'true');
    expect(mocks.footerProps?.loading).toBe(true);
  });

  it('covers strict live status, disabled validation copy, and removal', () => {
    const controller = makeController({
      queryData: { validationLevel: 'strict' } as never,
      validationLevel: 'off' as never,
      validatorJSON: '{}',
      hasChanges: true,
      hasValidator: true,
      isActive: true
    });
    render(<ValidationRulesView controller={controller} />);

    expect(screen.getByText('STRICT')).toBeInTheDocument();
    expect(screen.getByText('Validation is disabled.')).toBeInTheDocument();
    const remove = screen.getByTestId('validation-remove-btn');
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    expect(controller.handleRemove).toHaveBeenCalledOnce();
  });
});
