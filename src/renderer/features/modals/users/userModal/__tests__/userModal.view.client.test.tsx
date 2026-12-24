import type { UserModalController } from '@renderer/features/modals/users/userModal/userModal.types';
import type { RoleRef } from '@shared/types';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface RolePickerProbeProps {
  value: RoleRef[];
  disabled?: boolean;
  onChange: (roles: RoleRef[]) => void;
}

const mocks = vi.hoisted(() => ({
  rolePickerProps: null as RolePickerProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-testid': 'modal', 'data-title': title }, children)
}));

vi.mock('@renderer/features/userManagement/components/rolePicker', () => ({
  RolePicker: (props: RolePickerProbeProps) => {
    mocks.rolePickerProps = props;
    return React.createElement('div', { 'data-testid': 'role-picker' });
  }
}));

import { UserModalView } from '@renderer/features/modals/users/userModal/userModal.view';

function makeController(overrides: Partial<UserModalController> = {}): UserModalController {
  return {
    mode: 'create',
    connectionName: 'Production',
    modalId: 'user-editor',
    closeModal: vi.fn(),
    username: '',
    setUsername: vi.fn(),
    authDb: 'admin',
    setAuthDb: vi.fn(),
    password: '',
    setPassword: vi.fn(),
    revealPassword: false,
    setRevealPassword: vi.fn(),
    generatePassword: vi.fn(),
    hasSpecialChars: false,
    roles: [],
    setRoles: vi.fn(),
    availableRoles: [],
    rolesLoading: false,
    rolesError: false,
    wantsRoles: true,
    roleDiff: { added: [], removed: [] },
    isAtlas: false,
    scopes: [],
    addScope: vi.fn(),
    removeScope: vi.fn(),
    setScope: vi.fn(),
    atlasClusterName: undefined,
    description: '',
    setDescription: vi.fn(),
    deleteAfterDate: '',
    setDeleteAfterDate: vi.fn(),
    canSubmit: true,
    shellCommand: null,
    copyShellCommand: vi.fn(),
    isPending: false,
    submit: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rolePickerProps = null;
});

describe('UserModalView', () => {
  it('wires the create-user identity, password, roles, and Atlas fields', () => {
    const controller = makeController({ hasSpecialChars: true, isAtlas: true });
    const { container } = render(<UserModalView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Create User');
    expect(screen.getByText('Production')).toBeInTheDocument();
    const username = screen.getByPlaceholderText('e.g. app_user');
    const authDb = screen.getByPlaceholderText('admin');
    expect(username).toBeEnabled();
    expect(authDb).toBeEnabled();
    fireEvent.change(username, { target: { value: 'reporter' } });
    fireEvent.change(authDb, { target: { value: 'analytics' } });
    expect(controller.setUsername).toHaveBeenCalledWith('reporter');
    expect(controller.setAuthDb).toHaveBeenCalledWith('analytics');

    const password = container.querySelector('input[type="password"]');
    expect(password).not.toBeNull();
    fireEvent.change(password as HTMLInputElement, { target: { value: 'p@ssword' } });
    expect(controller.setPassword).toHaveBeenCalledWith('p@ssword');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    expect(controller.setRevealPassword).toHaveBeenCalledWith(true);
    expect(controller.generatePassword).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/must be percent-encoded/)).toBeInTheDocument();

    expect(screen.getByTestId('role-picker')).toBeInTheDocument();
    const nextRoles: RoleRef[] = [{ role: 'readWrite', db: 'analytics' }];
    mocks.rolePickerProps!.onChange(nextRoles);
    expect(controller.setRoles).toHaveBeenCalledWith(nextRoles);

    fireEvent.change(screen.getByPlaceholderText('e.g. CI service account'), {
      target: { value: 'CI account' }
    });
    const date = container.querySelector('input[type="date"]');
    fireEvent.change(date as HTMLInputElement, { target: { value: '2026-08-20' } });
    expect(controller.setDescription).toHaveBeenCalledWith('CI account');
    expect(controller.setDeleteAfterDate).toHaveBeenCalledWith('2026-08-20');
  });

  /**
   * Atlas scopes: which clusters and data lakes the user may reach.
   *
   * Three separate mechanisms, so three separate assertions: the rows render from the controller's
   * list, each row edits its own index (the failure that ships is an index mixed up between the
   * name input and the remove button), and the section is Atlas-only.
   */
  it('renders one row per scope and edits each by its own index', () => {
    const controller = makeController({
      isAtlas: true,
      atlasClusterName: 'Cluster0',
      scopes: [
        { name: 'Cluster0', type: 'CLUSTER' },
        { name: 'lake-1', type: 'DATA_LAKE' }
      ]
    });
    render(<UserModalView c={controller} />);

    const second = screen.getByRole('textbox', { name: 'Scope 2 name' });
    expect(second).toHaveValue('lake-1');
    fireEvent.change(second, { target: { value: 'lake-2' } });
    expect(controller.setScope).toHaveBeenCalledWith(1, { name: 'lake-2', type: 'DATA_LAKE' });

    // A `Button`, quiet at rest and red under the pointer, at the `sm` height of the select and the
    // field in its row.
    const remove = screen.getByRole('button', { name: 'Remove scope 1' });
    expect(remove).toHaveClass('h-7', 'text-foreground-tertiary', 'enabled:hover:text-error');
    fireEvent.click(remove);
    expect(controller.removeScope).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole('button', { name: /Add scope/ }));
    expect(controller.addScope).toHaveBeenCalledTimes(1);
  });

  it('offers this connection cluster as the placeholder, and no scopes section off Atlas', () => {
    const atlas = makeController({
      isAtlas: true,
      atlasClusterName: 'Shard-Prod',
      scopes: [{ name: '', type: 'CLUSTER' }]
    });
    render(<UserModalView c={atlas} />);
    expect(screen.getByRole('textbox', { name: 'Scope 1 name' })).toHaveAttribute(
      'placeholder',
      'Shard-Prod'
    );

    cleanup();
    render(<UserModalView c={makeController({ isAtlas: false, scopes: [] })} />);
    expect(screen.queryByRole('button', { name: /Add scope/ })).toBeNull();
  });

  it('renders edit-only identity locking, password fallback, and role diffs', () => {
    const controller = makeController({
      mode: 'edit',
      username: 'existing',
      roles: [{ role: 'read', db: 'sales' }],
      roleDiff: {
        added: [{ role: 'readWrite', db: 'sales' }],
        removed: [{ role: 'read', db: 'legacy' }]
      }
    });
    render(<UserModalView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Edit User');
    expect(screen.getByPlaceholderText('e.g. app_user')).toBeDisabled();
    expect(screen.getByPlaceholderText('admin')).toBeDisabled();
    expect(screen.getByText('Cannot be changed after creation.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Leave blank to keep current')).toBeInTheDocument();
    expect(screen.getByText('+readWrite@sales')).toBeInTheDocument();
    expect(screen.getByText('−read@legacy')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(controller.submit).toHaveBeenCalledTimes(1);
  });

  it('isolates password mode from roles and Atlas options and supports revealed input', () => {
    const controller = makeController({
      mode: 'password',
      revealPassword: true,
      wantsRoles: false,
      isAtlas: true
    });
    const { container } = render(<UserModalView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Change Password');
    expect(screen.getByPlaceholderText('Enter a new password')).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument();
    expect(screen.queryByTestId('role-picker')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('e.g. CI service account')).not.toBeInTheDocument();
    expect(container.querySelector('input[type="date"]')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change Password' })).toBeEnabled();
  });

  it('hides passwords for external authentication and shows the roles error', () => {
    const controller = makeController({ authDb: '$external', rolesError: true });
    render(<UserModalView c={controller} />);

    expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load roles for this connection.")).toBeInTheDocument();
    expect(screen.queryByTestId('role-picker')).not.toBeInTheDocument();
  });

  it('disables pending submission and closes its owning modal', () => {
    const controller = makeController({ isPending: true, canSubmit: true });
    const { unmount } = render(<UserModalView c={controller} />);

    expect(screen.getByRole('button', { name: 'Create User' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    unmount();

    const ready = makeController({
      mode: 'edit',
      connectionName: undefined,
      authDb: '',
      canSubmit: false
    });
    render(<UserModalView c={ready} />);
    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.getByText('admin')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ready.closeModal).toHaveBeenCalledWith('user-editor');
  });
});
