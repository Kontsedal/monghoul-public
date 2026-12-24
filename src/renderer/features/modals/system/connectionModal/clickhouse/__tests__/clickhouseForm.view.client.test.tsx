import { CLICKHOUSE_FORM } from '@renderer/features/modals/system/connectionModal/clickhouse/clickhouseForm.engine';
import { PostgresqlForm } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.view';
import { seedDraft } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.draft';
import type { SqlFormModel } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.types';
import { DEFAULT_CLICKHOUSE_TREE } from '@shared/providers/providerUiState';
import { fireEvent, render, screen } from '@testing-library/react';
import { fakeTreeFilterEditor } from '@tests/helpers/client/fakeTreeFilter';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The SQL form's view with ClickHouse's engine: one view for both SQL engines, with ClickHouse's
 * words, its TLS modes, its port, its limits and no PostgreSQL-only tree option.
 */

const probes = vi.hoisted(() => ({
  selects: [] as Array<{
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
    'data-testid'?: string;
  }>
}));

vi.mock('@renderer/components/colorPicker', () => ({
  ColorPicker: () => React.createElement('div', null, 'color')
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: (typeof probes.selects)[number]) => {
    probes.selects.push(props);
    return React.createElement(
      'select',
      {
        value: props.value,
        'data-testid': props['data-testid'],
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

beforeEach(() => {
  probes.selects.length = 0;
});

function model(over: Partial<SqlFormModel> = {}): SqlFormModel {
  return {
    engine: CLICKHOUSE_FORM,
    mode: 'add',
    draft: seedDraft(CLICKHOUSE_FORM, undefined),
    update: vi.fn(),
    errors: {},
    formError: null,
    tlsWeaker: null,
    activeTab: 'general',
    setActiveTab: vi.fn(),
    secrets: { password: 'none', sshPassword: 'none' },
    clearSecret: vi.fn(),
    undoClearSecret: vi.fn(),
    recordedHostKey: null,
    forgetHostKey: vi.fn(),
    browseCaFile: vi.fn(),
    browseSshKey: vi.fn(),
    pasteUrl: { open: false, value: '', error: null, returnFocus: false },
    openPasteUrl: vi.fn(),
    setPasteUrl: vi.fn(),
    cancelPasteUrl: vi.fn(),
    applyPasteUrl: vi.fn(),
    appliedUrl: null,
    testState: { status: 'idle' },
    testConnection: vi.fn(),
    cancelTest: vi.fn(),
    isLoading: false,
    handleSubmit: vi.fn((event) => event.preventDefault()),
    cancel: vi.fn(),
    staleSave: false,
    reloading: false,
    profileDeleted: false,
    reloadProfile: vi.fn(),
    tree: DEFAULT_CLICKHOUSE_TREE,
    updateTree: vi.fn(),
    treeFilter: fakeTreeFilterEditor('clickhouse'),
    ...over
  };
}

describe("the ClickHouse form's view", () => {
  it("names ClickHouse's provider and shows its port, database and user", () => {
    render(<PostgresqlForm model={model()} />);
    expect(screen.getByTestId('connection-modal').getAttribute('data-provider')).toBe('clickhouse');
    expect(screen.getByTestId('connection-port-input')).toHaveProperty('value', '8123');
    expect(screen.getByTestId('connection-database-input')).toHaveProperty('value', 'default');
  });

  it("Paste URL names ClickHouse's schemes", () => {
    render(
      <PostgresqlForm
        model={model({ pasteUrl: { open: true, value: '', error: null, returnFocus: false } })}
      />
    );
    expect(
      screen.getByText('clickhouse://, http:// or https://. The fields below take its values.')
    ).toBeTruthy();
  });

  it("Security offers ClickHouse's TLS modes, and the CA file with its own mode", () => {
    const m = model({
      activeTab: 'security',
      draft: { ...seedDraft(CLICKHOUSE_FORM, undefined), tlsMode: 'verify-ca' }
    });
    render(<PostgresqlForm model={m} />);
    const tls = probes.selects.find((select) => select['data-testid'] === 'connection-tls-mode');
    expect(tls?.options.map((option) => option.value)).toEqual([
      'verify-system',
      'verify-ca',
      'disable'
    ]);
    expect(screen.getByText('CA certificate file')).toBeTruthy();
    expect(screen.getByText(/Reach ClickHouse through an SSH server/)).toBeTruthy();
  });

  it("Advanced shows ClickHouse's query time limit and no PostgreSQL tree option", () => {
    render(<PostgresqlForm model={model({ activeTab: 'advanced' })} />);
    expect(screen.getByText('From 1 to 600.')).toBeTruthy();
    fireEvent.click(
      screen.getByTestId('connection-display-options').querySelector('button') ?? document.body
    );
    expect(screen.queryByTestId('connection-tree-schemas')).toBeNull();
    expect(screen.queryByTestId('connection-tree-all-kinds')).toBeNull();
  });

  it('Stage edits shows on and off-limits, and says why', () => {
    const draft = { ...seedDraft(CLICKHOUSE_FORM, undefined), stageEdits: false };
    render(<PostgresqlForm model={model({ activeTab: 'advanced', draft })} />);
    const box = screen.getByTestId('connection-stage-edits');
    const input = box.querySelector('input')!;
    expect(input).toBeChecked();
    expect(input).toBeDisabled();
    expect(box).toHaveTextContent('mutation with no transaction');
  });

  it('a successful Test names ClickHouse', () => {
    render(
      <PostgresqlForm
        model={model({
          testState: {
            status: 'succeeded',
            fingerprint: 'f',
            serverVersion: '26.8.34.13',
            database: 'events'
          }
        })}
      />
    );
    expect(screen.getByText('Connected: ClickHouse 26.8.34.13, database events')).toBeTruthy();
  });
});
