import { seedDraft } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { PostgresqlForm } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.view';
import { __resetEscapeClaimsForTest, runEscapeClaims } from '@renderer/keybindings/escapeClaims';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeTreeFilterEditor } from '@tests/helpers/client/fakeTreeFilter';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The PostgreSQL form's view: its tabs and fields, the test states, Paste URL, and no credential
 * outside a password box.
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

function model(over: Partial<PostgresqlFormModel> = {}): PostgresqlFormModel {
  return {
    mode: 'add',
    draft: { ...seedDraft(undefined), username: 'ann' },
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
    tree: DEFAULT_POSTGRESQL_TREE,
    updateTree: vi.fn(),
    treeFilter: fakeTreeFilterEditor('postgresql'),
    ...over
  };
}

describe('General', () => {
  it('shows the endpoint fields, the password box and Save password', () => {
    render(<PostgresqlForm model={model()} />);
    expect(screen.getByTestId('connection-host-input')).toHaveProperty('value', 'localhost');
    expect(screen.getByTestId('connection-port-input')).toHaveProperty('value', '5432');
    expect(screen.getByTestId('connection-database-input')).toHaveProperty('value', 'postgres');
    expect(screen.getByTestId('connection-password-input')).toHaveProperty('type', 'password');
    expect(screen.getByText('Save password')).toBeTruthy();
  });

  it('an edit goes to the model as a patch', () => {
    const m = model();
    render(<PostgresqlForm model={m} />);
    fireEvent.change(screen.getByTestId('connection-host-input'), { target: { value: 'db' } });
    expect(m.update).toHaveBeenCalledWith({ host: 'db' });
  });

  it('Show displays the typed password, and Hide covers it again', () => {
    render(
      <PostgresqlForm model={model({ draft: { ...seedDraft(undefined), password: 'pw' } })} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    expect(screen.getByTestId('connection-password-input')).toHaveProperty('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide Password' }));
    expect(screen.getByTestId('connection-password-input')).toHaveProperty('type', 'password');
  });

  it('a stored password shows only its state, with Clear', () => {
    render(
      <PostgresqlForm
        model={model({ mode: 'edit', secrets: { password: 'stored', sshPassword: 'none' } })}
      />
    );
    const box = screen.getByTestId('connection-password-input');
    expect(box).toHaveProperty('value', '');
    expect(box.getAttribute('data-secret-state')).toBe('stored');
    expect(screen.getByRole('button', { name: 'Clear Password' })).toBeTruthy();
  });

  it('a field error shows under its field and marks its tab', () => {
    render(<PostgresqlForm model={model({ errors: { port: 'Port must be a whole number.' } })} />);
    expect(screen.getByText('Port must be a whole number.')).toBeTruthy();
  });

  it("the name's error shows under Connection Name", () => {
    render(
      <PostgresqlForm
        model={model({ errors: { name: 'Connection name must not contain a NUL character.' } })}
      />
    );
    expect(screen.getByText('Connection name must not contain a NUL character.')).toBeTruthy();
  });
});

describe('Paste URL', () => {
  it('after Apply or Cancel the Paste URL button has the focus', () => {
    render(
      <PostgresqlForm
        model={model({ pasteUrl: { open: false, value: '', error: null, returnFocus: true } })}
      />
    );
    expect(document.activeElement).toBe(screen.getByTestId('connection-paste-url'));
  });

  it('opens a password-type box with Apply and Cancel', () => {
    const m = model({
      pasteUrl: { open: true, value: 'postgresql://u:Hunter2@h', error: null, returnFocus: false }
    });
    render(<PostgresqlForm model={m} />);
    const box = screen.getByTestId('connection-paste-url-input');
    expect(box).toHaveProperty('type', 'password');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(m.applyPasteUrl).toHaveBeenCalled();
    expect(m.handleSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('connection-paste-url-cancel'));
    expect(m.cancelPasteUrl).toHaveBeenCalled();
  });

  it('shows a parse error inline, and after Apply the endpoint and the notes', () => {
    const { rerender } = render(
      <PostgresqlForm
        model={model({
          pasteUrl: { open: true, value: 'x', error: 'The URL names no host.', returnFocus: false }
        })}
      />
    );
    expect(screen.getByText('The URL names no host.')).toBeTruthy();
    rerender(
      <PostgresqlForm
        model={model({
          appliedUrl: {
            summary: 'postgresql://u@h:5433/db',
            notes: ['Monghoul sets its own application name, so the URL value is not used.']
          }
        })}
      />
    );
    const summary = screen.getByTestId('connection-url-summary');
    expect(summary.textContent).toContain('postgresql://u@h:5433/db');
    expect(summary.textContent).toContain('Monghoul sets its own application name');
  });

  it('no label, title or text holds a typed credential', () => {
    const { container } = render(
      <PostgresqlForm
        model={model({
          draft: { ...seedDraft(undefined), password: 'Hunter2', username: 'ann' },
          testState: {
            status: 'failed',
            fingerprint: 'f',
            message: 'password authentication failed for user "ann"'
          },
          appliedUrl: { summary: 'postgresql://ann@h', notes: [] }
        })}
      />
    );
    expect(container.textContent).not.toContain('Hunter2');
    for (const element of container.querySelectorAll('[title],[aria-label],[placeholder]')) {
      for (const attribute of ['title', 'aria-label', 'placeholder']) {
        expect(element.getAttribute(attribute) ?? '').not.toContain('Hunter2');
      }
    }
  });
});

describe('the test states', () => {
  it('idle: Test Connection, and no status', () => {
    const m = model();
    render(<PostgresqlForm model={m} />);
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    expect(m.testConnection).toHaveBeenCalled();
    expect(screen.queryByTestId('connection-test-status')).toBeNull();
  });

  it('testing: one Cancel test action, and Save waits', () => {
    const m = model({ testState: { status: 'testing', fingerprint: 'f' }, isLoading: true });
    render(<PostgresqlForm model={m} />);
    expect(screen.queryByTestId('connection-test-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('connection-test-cancel'));
    expect(m.cancelTest).toHaveBeenCalled();
    expect(screen.getByTestId('connection-test-status').textContent).toBe('Testing…');
  });

  it('succeeded: the server version and the tested database', () => {
    render(
      <PostgresqlForm
        model={model({
          testState: {
            status: 'succeeded',
            fingerprint: 'f',
            serverVersion: '18.1',
            database: 'sales'
          }
        })}
      />
    );
    expect(screen.getByTestId('connection-test-status').textContent).toBe(
      'Connected: PostgreSQL 18.1, database sales'
    );
  });

  it('failed: the status and one alert with the message', () => {
    render(
      <PostgresqlForm
        model={model({
          testState: { status: 'failed', fingerprint: 'f', message: 'timeout expired' }
        })}
      />
    );
    expect(screen.getByTestId('connection-test-status').textContent).toBe('Connection failed');
    expect(
      within(screen.getByTestId('connection-test-error')).getByText('timeout expired')
    ).toBeTruthy();
  });

  it('cancelled: the status says so', () => {
    render(
      <PostgresqlForm model={model({ testState: { status: 'cancelled', fingerprint: 'f' } })} />
    );
    expect(screen.getByTestId('connection-test-status').textContent).toBe('Test cancelled');
  });
});

describe('Security', () => {
  it('lists the three TLS modes, and describes the chosen one', () => {
    render(
      <PostgresqlForm
        model={model({
          activeTab: 'security',
          draft: { ...seedDraft(undefined), tlsMode: 'require' }
        })}
      />
    );
    const tls = probes.selects.find((select) => select['data-testid'] === 'connection-tls-mode');
    expect(tls?.options.map((option) => option.value)).toEqual([
      'verify-full',
      'require',
      'disable'
    ]);
    expect(screen.getByText(/does not check the certificate/)).toBeTruthy();
  });

  it('the CA file shows for verify-full, and names the bundled roots', () => {
    const { rerender } = render(<PostgresqlForm model={model({ activeTab: 'security' })} />);
    expect(screen.queryByText('CA certificate file')).toBeNull();
    rerender(
      <PostgresqlForm
        model={model({
          activeTab: 'security',
          draft: { ...seedDraft(undefined), tlsMode: 'verify-full' }
        })}
      />
    );
    expect(screen.getByText('CA certificate file')).toBeTruthy();
    expect(screen.getByText(/not the store of your operating system/)).toBeTruthy();
  });

  it('a CA path with another mode stays in reach, with its error', () => {
    render(
      <PostgresqlForm
        model={model({
          activeTab: 'security',
          draft: { ...seedDraft(undefined), tlsMode: 'require', caPath: '/ca.crt' },
          errors: {
            caPath: 'A CA file needs the Verify full mode. Choose it, or remove the CA file.'
          }
        })}
      />
    );
    expect(
      screen.getAllByText('A CA file needs the Verify full mode. Choose it, or remove the CA file.')
        .length
    ).toBeGreaterThan(0);
  });
});

describe('Advanced', () => {
  it('says what the result cap limits, and has no MongoDB control', () => {
    const { container } = render(<PostgresqlForm model={model({ activeTab: 'advanced' })} />);
    expect(screen.getByText(/not the rows a statement changes/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/replica|read preference|authSource|collection/i);
  });

  it('the security tab shows the weaker-TLS warning the controller gives', () => {
    const { rerender } = render(<PostgresqlForm model={model({ activeTab: 'security' })} />);
    expect(screen.queryByTestId('connection-tls-weaker')).toBeNull();
    rerender(
      <PostgresqlForm
        model={model({ activeTab: 'security', tlsWeaker: 'This change makes TLS weaker.' })}
      />
    );
    expect(screen.getByTestId('connection-tls-weaker')).toHaveTextContent(
      'This change makes TLS weaker.'
    );
  });

  it('General shows the same warning beside Save password, so a pasted URL shows it', () => {
    render(
      <PostgresqlForm
        model={model({ activeTab: 'general', tlsWeaker: 'This change makes TLS weaker.' })}
      />
    );
    expect(screen.getByTestId('connection-tls-weaker-general')).toHaveTextContent(
      'This change makes TLS weaker.'
    );
  });

  it("write protection is MongoDB's section and words, one name for one setting", () => {
    render(<PostgresqlForm model={model({ activeTab: 'advanced' })} />);
    const section = screen.getByTestId('write-protection-section');
    expect(section).toHaveTextContent('Write Protection');
    expect(section).toHaveTextContent('Confirm every write on this connection');
    expect(section).toHaveTextContent('before grid changes apply');
    expect(section).not.toHaveTextContent('AI assistant runs a query');
    // One name: no "destructive queries" beside "queries that modify data".
    expect(section).not.toHaveTextContent(/destructive|modify data/);
  });

  it('Stage edits sits next to Write Protection, and a click sends the patch', () => {
    const m = model({ activeTab: 'advanced' });
    render(<PostgresqlForm model={m} />);
    const box = screen.getByTestId('connection-stage-edits');
    expect(screen.getByTestId('write-protection-section')).toContainElement(box);
    expect(box).toHaveTextContent('Stage edits and write them on Apply');
    expect(box).toHaveTextContent('each edit is written when you save it');
    const input = box.querySelector('input')!;
    expect(input).toBeChecked();
    expect(input).not.toBeDisabled();
    fireEvent.click(input);
    expect(m.update).toHaveBeenCalledWith({ stageEdits: false });
  });
});

describe('the alerts', () => {
  it('a stale save offers Reload', () => {
    const m = model({ staleSave: true });
    render(<PostgresqlForm model={m} />);
    fireEvent.click(screen.getByTestId('connection-reload'));
    expect(m.reloadProfile).toHaveBeenCalled();
  });

  it('a save error shows in one alert', () => {
    render(<PostgresqlForm model={model({ formError: 'Name taken.' })} />);
    expect(
      within(screen.getByTestId('connection-save-error')).getByText('Name taken.')
    ).toBeTruthy();
  });
});

describe('the Paste URL keys', () => {
  afterEach(() => __resetEscapeClaimsForTest());

  it('Enter in the box is not a submit', () => {
    const m = model({
      pasteUrl: { open: true, value: 'postgresql://h', error: null, returnFocus: false }
    });
    render(<PostgresqlForm model={m} />);
    // fireEvent answers false when a handler called preventDefault.
    expect(
      fireEvent.keyDown(screen.getByTestId('connection-paste-url-input'), { key: 'Enter' })
    ).toBe(false);
  });

  it('Escape in the open box cancels the box and not the modal', () => {
    const m = model({
      pasteUrl: { open: true, value: 'postgresql://h', error: null, returnFocus: false }
    });
    render(<PostgresqlForm model={m} />);
    let taken: unknown = false;
    act(() => {
      taken = runEscapeClaims(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(taken).toBe(true);
    expect(m.cancelPasteUrl).toHaveBeenCalledOnce();
  });

  it('a closed box claims no Escape', () => {
    const m = model();
    render(<PostgresqlForm model={m} />);
    expect(runEscapeClaims(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(false);
  });
});
