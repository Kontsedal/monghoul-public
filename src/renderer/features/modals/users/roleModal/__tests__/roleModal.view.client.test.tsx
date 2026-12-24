import type { RoleModalController } from '@renderer/features/modals/users/roleModal/roleModal.types';
import type { ResourceSpec, RoleRef } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ResourcePickerProbeProps {
  value: ResourceSpec;
  roleDb: string;
  onChange: (resource: ResourceSpec) => void;
  allowAnyResource?: boolean;
}

interface RolePickerProbeProps {
  value: RoleRef[];
  onChange: (roles: RoleRef[]) => void;
}

interface CheckListProbeProps {
  groups: Array<{ id: string; items: Array<{ value: string }> }>;
  selected: Set<string>;
  onToggle: (action: string) => void;
  onToggleGroup: (group: string, next: boolean) => void;
  defaultCollapsed: boolean;
  maxHeight: number;
}

const mocks = vi.hoisted(() => ({
  resourcePickerProps: null as ResourcePickerProbeProps | null,
  rolePickerProps: null as RolePickerProbeProps | null,
  checkListProps: null as CheckListProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-testid': 'modal', 'data-title': title }, children)
}));

vi.mock('@renderer/features/userManagement/components/resourcePicker', () => ({
  ResourcePicker: (props: ResourcePickerProbeProps) => {
    mocks.resourcePickerProps = props;
    return React.createElement('div', { 'data-testid': 'resource-picker' });
  }
}));

vi.mock('@renderer/features/userManagement/components/rolePicker', () => ({
  RolePicker: (props: RolePickerProbeProps) => {
    mocks.rolePickerProps = props;
    return React.createElement('div', { 'data-testid': 'role-picker' });
  }
}));

vi.mock('@renderer/components/groupedCheckList', () => ({
  GroupedCheckList: (props: CheckListProbeProps) => {
    mocks.checkListProps = props;
    return React.createElement('div', { 'data-testid': 'action-picker' });
  }
}));

import { RoleModalView } from '@renderer/features/modals/users/roleModal/roleModal.view';

function makeController(overrides: Partial<RoleModalController> = {}): RoleModalController {
  return {
    mode: 'create',
    isAtlasManaged: false,
    connectionName: 'Production',
    modalId: 'role-editor',
    closeModal: vi.fn(),
    roleName: '',
    setRoleName: vi.fn(),
    db: 'admin',
    setDb: vi.fn(),
    privRows: [],
    addRow: vi.fn(),
    removeRow: vi.fn(),
    setRowResource: vi.fn(),
    toggleRowAction: vi.fn(),
    toggleRowGroup: vi.fn(),
    inheritedRoles: [],
    setInheritedRoles: vi.fn(),
    availableRoles: [],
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
  mocks.resourcePickerProps = null;
  mocks.rolePickerProps = null;
  mocks.checkListProps = null;
});

describe('RoleModalView', () => {
  it('renders an editable empty role and forwards identity, add, submit, and close actions', () => {
    const controller = makeController();
    render(<RoleModalView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Create Role');
    expect(screen.getByText(/No privileges yet/)).toBeInTheDocument();
    const roleName = screen.getByPlaceholderText('e.g. reporting');
    const database = screen.getByPlaceholderText('admin');
    expect(roleName).toBeEnabled();
    expect(database).toBeEnabled();
    fireEvent.change(roleName, { target: { value: 'reporting' } });
    fireEvent.change(database, { target: { value: 'sales' } });
    expect(controller.setRoleName).toHaveBeenCalledWith('reporting');
    expect(controller.setDb).toHaveBeenCalledWith('sales');

    fireEvent.click(screen.getByRole('button', { name: 'Add privilege' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create Role' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.addRow).toHaveBeenCalledTimes(1);
    expect(controller.submit).toHaveBeenCalledTimes(1);
    expect(controller.closeModal).toHaveBeenCalledWith('role-editor');
  });

  it('renders a populated edit row and forwards resource, action, group, and inheritance edits', () => {
    const resource = { db: 'sales', collection: 'orders' } as ResourceSpec;
    const controller = makeController({
      mode: 'edit',
      roleName: 'reporting',
      db: 'sales',
      privRows: [{ id: 'priv-1', resource, actions: ['find', 'insert'] }],
      inheritedRoles: [{ role: 'read', db: 'sales' }]
    });
    render(<RoleModalView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Edit Role');
    expect(screen.getByPlaceholderText('e.g. reporting')).toBeDisabled();
    expect(screen.getByPlaceholderText('admin')).toBeDisabled();
    expect(screen.getByText(/Privilege 1/)).toHaveTextContent('2 actions');
    expect(screen.getByTestId('resource-picker')).toBeInTheDocument();
    expect(mocks.resourcePickerProps).toMatchObject({ value: resource, roleDb: 'sales' });
    expect(mocks.checkListProps?.selected).toEqual(new Set(['find', 'insert']));
    expect(mocks.checkListProps).toMatchObject({ defaultCollapsed: true, maxHeight: 220 });

    const nextResource = { db: 'sales', collection: 'customers' } as ResourceSpec;
    mocks.resourcePickerProps!.onChange(nextResource);
    mocks.checkListProps!.onToggle('update');
    const firstGroup = mocks.checkListProps!.groups[0]!;
    mocks.checkListProps!.onToggleGroup(firstGroup.id, true);
    mocks.checkListProps!.onToggleGroup('unknown-group', false);
    const nextRoles: RoleRef[] = [{ role: 'readWrite', db: 'sales' }];
    mocks.rolePickerProps!.onChange(nextRoles);

    expect(controller.setRowResource).toHaveBeenCalledWith('priv-1', nextResource);
    expect(controller.toggleRowAction).toHaveBeenCalledWith('priv-1', 'update');
    expect(controller.toggleRowGroup).toHaveBeenCalledWith(
      'priv-1',
      firstGroup.items.map((item) => item.value),
      true
    );
    expect(controller.toggleRowGroup).toHaveBeenCalledWith('priv-1', [], false);
    expect(controller.setInheritedRoles).toHaveBeenCalledWith(nextRoles);

    fireEvent.click(screen.getByRole('button', { name: 'Remove privilege' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(controller.removeRow).toHaveBeenCalledWith('priv-1');
    expect(controller.submit).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/This role lives on/)).toHaveTextContent('sales');
  });

  /**
   * Add privilege and Remove privilege are `Button` primitives, so their hover is the primitive's.
   * happy-dom applies no `:hover`, so the claim is about the classes that produce it.
   */
  it('draws Add privilege and Remove privilege as Buttons that answer the pointer', () => {
    const controller = makeController({
      privRows: [{ id: 'priv-1', resource: { db: 'sales' } as ResourceSpec, actions: [] }]
    });
    render(<RoleModalView c={controller} />);

    const remove = screen.getByRole('button', { name: 'Remove privilege' });
    expect(remove).toHaveClass('text-foreground-tertiary', 'enabled:hover:text-error');
    expect(remove).toHaveAttribute('title', 'Remove privilege');

    const add = screen.getByRole('button', { name: 'Add privilege' });
    expect(add).toHaveClass('enabled:hover:bg-hover');
    expect(add.getAttribute('style') ?? '').not.toContain('--color-primary');
  });

  it('uses breadcrumb and scope fallbacks for an empty non-admin database', () => {
    render(<RoleModalView c={makeController({ db: '', connectionName: undefined })} />);

    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.getAllByText('admin').length).toBeGreaterThan(1);
    expect(screen.getByText(/This role lives on/)).toHaveTextContent('admin');
  });

  it('locks footer actions while pending or invalid', () => {
    const { rerender } = render(
      <RoleModalView c={makeController({ isPending: true, canSubmit: true })} />
    );
    expect(screen.getByRole('button', { name: 'Create Role' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

    rerender(<RoleModalView c={makeController({ canSubmit: false })} />);
    expect(screen.getByRole('button', { name: 'Create Role' })).toBeDisabled();
  });

  /**
   * Atlas custom roles can only grant the Atlas action subset, and cannot grant `anyResource` at
   * all. An invalid pick would travel to the Admin API and come back as a mapped 400, which reads
   * to a user as "the app is broken" rather than "that does not exist here".
   *
   * The two assertions are separate mechanisms: the grid narrows off the catalog, the resource
   * picker loses an option. Break either and exactly one fails.
   */
  it('narrows the action grid and drops anyResource for an Atlas-managed connection', () => {
    const selfHosted = makeController({
      privRows: [
        {
          id: 'priv-1',
          resource: { db: 'sales', collection: 'orders' } as ResourceSpec,
          actions: []
        }
      ]
    });
    render(<RoleModalView c={selfHosted} />);
    const selfHostedActions = mocks.checkListProps!.groups.flatMap((g) => g.items.length);
    const selfHostedTotal = selfHostedActions.reduce((a, b) => a + b, 0);
    expect(mocks.resourcePickerProps!.allowAnyResource).toBe(true);

    const atlas = makeController({
      privRows: [
        {
          id: 'priv-1',
          resource: { db: 'sales', collection: 'orders' } as ResourceSpec,
          actions: []
        }
      ],
      isAtlasManaged: true
    });
    render(<RoleModalView c={atlas} />);
    const atlasTotal = mocks
      .checkListProps!.groups.flatMap((g) => g.items.length)
      .reduce((a, b) => a + b, 0);

    // A strict subset: Atlas has fewer actions, and it has at least one.
    expect(atlasTotal).toBeGreaterThan(0);
    expect(atlasTotal).toBeLessThan(selfHostedTotal);
    expect(mocks.resourcePickerProps!.allowAnyResource).toBe(false);
  });

  it('sends the NARROWED group to toggleRowGroup for an Atlas connection', () => {
    // The group-toggle has to use the same narrowed list the grid rendered, or ticking a group
    // header selects actions the grid never offered, the exact shape of pick that returns a mapped
    // 400.
    //
    // Every group, not just the first: most groups are identical in both catalogs, so a one-group
    // version of this case would pass with the narrowing removed. It only discriminates on the
    // groups Atlas actually trims.
    const atlas = makeController({
      privRows: [
        {
          id: 'priv-1',
          resource: { db: 'sales', collection: 'orders' } as ResourceSpec,
          actions: []
        }
      ],
      isAtlasManaged: true
    });
    render(<RoleModalView c={atlas} />);

    const rendered = mocks.checkListProps!.groups;
    for (const group of rendered) {
      mocks.checkListProps!.onToggleGroup(group.id, true);
    }

    const calls = vi.mocked(atlas.toggleRowGroup).mock.calls;
    expect(calls).toHaveLength(rendered.length);
    rendered.forEach((group, i) => {
      expect(calls[i]![1]).toEqual(group.items.map((item) => item.value));
    });
  });
});
