import type { CapabilityFlags } from '@renderer/features/userManagement/capability';
import type { UserManagementController } from '@renderer/features/userManagement/userManagement.types';
import type { MongoRole, MongoUser } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { highlightEveryRow, mockCallsOf } from '@tests/helpers/client/menuInertness';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface MenuItemProbe {
  id: string;
  label: string;
  onClick: () => void;
}

interface MenuProbeProps {
  open: boolean;
  items: MenuItemProbe[];
  onClose: () => void;
}

const mocks = vi.hoisted(() => ({
  menuData: null as unknown,
  menuOpen: false,
  openMenu: vi.fn(),
  closeMenu: vi.fn(),
  menuProps: null as MenuProbeProps | null
}));

vi.mock('@renderer/components/menu', () => ({
  useContextMenu: () => ({
    data: mocks.menuData,
    isOpen: mocks.menuOpen,
    position: { x: 10, y: 20 },
    open: mocks.openMenu,
    close: mocks.closeMenu
  }),
  Menu: (props: MenuProbeProps) => {
    mocks.menuProps = props;
    return React.createElement(
      'div',
      { 'data-testid': 'action-menu' },
      props.items.map((item) =>
        React.createElement('button', { key: item.id, onClick: item.onClick }, item.label)
      )
    );
  }
}));

vi.mock('@renderer/primitives/display/badge', () => ({
  Badge: ({ children, title }: { children: React.ReactNode; title?: string }) =>
    React.createElement('span', { title }, children)
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => {
    const { variant: _variant, size: _size, ...buttonProps } = props;
    return React.createElement('button', { ...buttonProps, type: 'button' }, children);
  }
}));

vi.mock('@renderer/primitives/feedback/loader', () => ({
  Loader: () => React.createElement('div', { 'data-testid': 'loader' })
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('div', { role: 'alert' }, title, children)
}));

/*
 * `CapabilityChip` is not mocked, on purpose. A double that stands in for a real control hides a
 * defect in that control (`guides/ui-guide.md` says so about the `Switch` double that hid 49
 * unnamed debloater switches), and the chip's own behaviour, dropping its word at the narrowest
 * toolbar tier while keeping its message, is what the cases below are about.
 */

import { UserManagementView } from '@renderer/features/userManagement/userManagement.view';

const fullCapability: CapabilityFlags = {
  mode: 'full',
  loading: false,
  readOnly: false,
  canList: true,
  canCreateUser: true,
  canEditUser: true,
  canDeleteUser: true,
  canManageRoles: true,
  authEnabled: true,
  connectedUser: { user: 'admin', db: 'admin' },
  banner: null
};

/** A server with access control off: the one mode whose chip is a WARNING rather than info. */
const authDisabledCapability: CapabilityFlags = {
  ...fullCapability,
  mode: 'auth-disabled',
  authEnabled: false,
  connectedUser: null,
  banner: {
    variant: 'warning',
    message: 'This server runs without access control. Anyone who can reach it has full access.'
  }
};

const readOnlyCapability: CapabilityFlags = {
  ...fullCapability,
  mode: 'self-only',
  readOnly: true,
  canList: false,
  canCreateUser: false,
  canEditUser: false,
  canDeleteUser: false,
  canManageRoles: false
};

const manyRolesUser: MongoUser = {
  _id: 'shop.analyst',
  user: 'analyst',
  db: 'shop',
  mechanisms: ['SCRAM-SHA-256'],
  roles: [
    { role: 'read', db: 'shop' },
    { role: 'write', db: 'shop' },
    { role: 'audit', db: 'admin' },
    { role: 'backup', db: 'admin' },
    { role: 'clusterMonitor', db: 'admin' }
  ]
};

const externalUser: MongoUser = {
  _id: '$external.external-user',
  user: 'external-user',
  db: '$external',
  mechanisms: [],
  roles: []
};

const passwordlessUser: MongoUser = {
  _id: 'shop.passwordless',
  user: 'passwordless',
  db: 'shop',
  mechanisms: [],
  roles: []
};

const customRole: MongoRole = {
  role: 'reporter',
  db: 'shop',
  isBuiltin: false,
  roles: [{ role: 'read', db: 'shop' }],
  inheritedRoles: []
};

const builtInRole: MongoRole = {
  role: 'read',
  db: 'admin',
  isBuiltin: true,
  roles: [],
  inheritedRoles: []
};

/**
 * What an element draws, with its visually hidden twin removed. The capability chip keeps a
 * `.sr-only` span at every tier, so `toHaveTextContent` reads the word even when the word is not
 * on screen.
 */
const drawnText = (el: HTMLElement): string =>
  (el.textContent ?? '').replace(el.querySelector('.sr-only')?.textContent ?? '', '').trim();

function makeController(
  overrides: Partial<UserManagementController> = {}
): UserManagementController {
  return {
    activeView: 'users',
    setActiveView: vi.fn(),
    cap: fullCapability,
    openConnectAtlas: vi.fn(),
    users: [manyRolesUser, externalUser, passwordlessUser],
    userSearch: '',
    setUserSearch: vi.fn(),
    roles: [builtInRole, customRole],
    selectedRole: null,
    selectRole: vi.fn(),
    closeRoleDetail: vi.fn(),
    // Width is a DOM measurement and happy-dom computes none, so the default is the wide,
    // everything-showing case and the narrow ones are set per case.
    containerRef: vi.fn(),
    isTooNarrowForTable: false,
    toolbarTier: 'full',
    rolePrivileges: [],
    roleActionCount: 0,
    roleInheritedCount: 0,
    roleMembers: null,
    roleDetailIsLoading: false,
    roleMembersIsLoading: false,
    roleDetailError: null,
    roleSearch: '',
    setRoleSearch: vi.fn(),
    isLoading: false,
    isError: false,
    errorMessage: null,
    refetch: vi.fn(),
    openCreateUser: vi.fn(),
    openEditUser: vi.fn(),
    openChangePassword: vi.fn(),
    confirmDeleteUser: vi.fn(),
    openCreateRole: vi.fn(),
    openEditRole: vi.fn(),
    confirmDeleteRole: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.menuData = null;
  mocks.menuOpen = false;
  mocks.menuProps = null;
});

describe('UserManagementView', () => {
  it('wires user-mode navigation, filtering, creation, and refresh', () => {
    const controller = makeController();
    render(<UserManagementView controller={controller} />);

    // `full` carries no banner, so the chip draws nothing. A chip on a healthy connection would
    // be chrome marking the absence of a problem.
    expect(screen.queryByTitle(/access control|privilege|Atlas blocks/)).not.toBeInTheDocument();
    /*
     * `radio`, not `button`. The switch is `SegmentedGroup`, whose segments are real
     * `<input type="radio">`s, which gives the native keyboard model. It also means the
     * already-chosen segment fires nothing: React's change plugin only calls `onChange` for a radio
     * whose checked value moved, so clicking Users here (the view this controller reports) is
     * correctly a no-op rather than a second write.
     */
    fireEvent.click(screen.getByRole('radio', { name: 'Roles' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Users' }));
    expect(controller.setActiveView).toHaveBeenCalledExactlyOnceWith('roles');

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter users' }), {
      target: { value: 'analyst' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'New User' }));
    fireEvent.click(screen.getByTitle('Refresh'));
    expect(controller.setUserSearch).toHaveBeenCalledWith('analyst');
    expect(controller.openCreateUser).toHaveBeenCalledOnce();
    expect(controller.refetch).toHaveBeenCalledOnce();
  });

  it('renders Atlas connection actions for readonly and managed modes', () => {
    const readonlyController = makeController({
      cap: { ...readOnlyCapability, mode: 'atlas-readonly' }
    });
    const { rerender } = render(<UserManagementView controller={readonlyController} />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect Atlas API keys' }));
    expect(readonlyController.openConnectAtlas).toHaveBeenCalledOnce();

    const managedController = makeController({
      cap: { ...fullCapability, mode: 'atlas-managed', atlasClusterName: 'Main Cluster' }
    });
    rerender(<UserManagementView controller={managedController} />);
    fireEvent.click(screen.getByTitle('Manage Atlas API keys'));
    expect(screen.getByTitle('Manage Atlas API keys')).toHaveTextContent('atlas');
    expect(screen.getByTitle('Manage Atlas API keys')).toHaveTextContent('Main Cluster');
    expect(managedController.openConnectAtlas).toHaveBeenCalledOnce();

    rerender(
      <UserManagementView
        controller={makeController({
          cap: { ...fullCapability, mode: 'atlas-managed', atlasClusterName: undefined }
        })}
      />
    );
    expect(screen.getByTitle('Manage Atlas API keys')).toHaveTextContent('atlas');
  });

  /**
   * The floor. Width is a DOM measurement and happy-dom computes none, so `isTooNarrowForTable`
   * arrives as a prop here, and these cases are about what the view does with it. The number behind
   * it is held by `userManagement.widths.client.test.ts` against the toolbar, and `bun run layout:check`
   * holds the geometry.
   */
  it('shows what the tab IS below the floor, and collapses the toolbar with it', () => {
    const { rerender } = render(
      <UserManagementView
        controller={makeController({ isTooNarrowForTable: true, cap: authDisabledCapability })}
      />
    );

    const summary = screen.getByTestId('user-management-too-narrow');
    expect(summary).toHaveTextContent('3 users');
    // The degraded-mode word survives the narrowing rather than being dropped with the chip: a
    // connection running without access control is MORE worth saying at 300px, not less.
    expect(summary).toHaveTextContent('no auth');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    // The toolbar keeps navigation and the two controls with no other route, and drops the filter
    // field, which filters a list that is not on screen.
    expect(screen.getByRole('radiogroup', { name: 'User management view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh users' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New User' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Filter users' })).not.toBeInTheDocument();

    rerender(
      <UserManagementView
        controller={makeController({ isTooNarrowForTable: true, activeView: 'roles' })}
      />
    );
    const roleSummary = screen.getByTestId('user-management-too-narrow');
    expect(roleSummary).toHaveTextContent('2 roles');
    expect(roleSummary).toHaveTextContent('1 custom');
  });

  /** The ladder, which stops the row growing a second line at any capability mode and width. */
  it('sheds a button label before a status word, and never a control', () => {
    const { rerender } = render(
      <UserManagementView
        controller={makeController({ toolbarTier: 'noButtonLabels', cap: authDisabledCapability })}
      />
    );
    // The label is gone and the button is not: it keeps its accessible name and its title.
    expect(screen.getByRole('button', { name: 'New User' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New User' })).not.toHaveTextContent('New User');
    // The status word outlives every button label, because the glyph cannot say WHICH mode.
    // Drawn, not merely announced.
    expect(drawnText(screen.getByTitle(/access control/))).toBe('no auth');

    rerender(
      <UserManagementView
        controller={makeController({ toolbarTier: 'noChipLabel', cap: authDisabledCapability })}
      />
    );
    expect(screen.getByRole('button', { name: 'New User' })).toBeInTheDocument();
    // The word is not drawn, and `drawnText` is what says so: `toHaveTextContent` reads the hidden
    // twin as well.
    const chip = screen.getByTitle(/access control/);
    expect(drawnText(chip)).toBe('');
    // And it is still announced, word and message together, so the width costs a screen reader
    // nothing.
    expect(chip.querySelector('.sr-only')).toHaveTextContent(
      'no auth — This server runs without access control.'
    );
  });

  it('renders loading and both explicit and fallback error states', () => {
    const { rerender } = render(
      <UserManagementView controller={makeController({ isLoading: true })} />
    );
    expect(screen.getByTestId('loader')).toBeInTheDocument();

    const errorController = makeController({ isError: true, errorMessage: 'Permission denied' });
    rerender(<UserManagementView controller={errorController} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load user dataPermission denied");
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(errorController.refetch).toHaveBeenCalledOnce();

    rerender(
      <UserManagementView controller={makeController({ isError: true, errorMessage: null })} />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('An unknown error occurred.');
  });

  it('renders user roles and routes permitted user menu actions', () => {
    mocks.menuData = manyRolesUser;
    mocks.menuOpen = true;
    const controller = makeController();
    render(<UserManagementView controller={controller} />);

    expect(screen.getByText('analyst')).toBeInTheDocument();
    // The chip draws the role name and a dim `@db` suffix as two nodes.
    expect(screen.getByText('audit').closest('[data-testid="role-chip"]')).toHaveTextContent(
      'audit@admin'
    );
    expect(screen.getByText('+1').closest('[data-testid="role-chip"]')).toHaveAttribute(
      'title',
      expect.stringContaining('clusterMonitor')
    );
    expect(screen.getByText('external')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getAllByText('no roles')).toHaveLength(2);

    const actions = screen.getByRole('button', { name: 'Actions for shop.analyst' });
    fireEvent.click(actions);
    fireEvent.contextMenu(actions.closest('tr')!);
    expect(mocks.openMenu).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Roles' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete User' }));
    expect(controller.openEditUser).toHaveBeenCalledWith(manyRolesUser);
    expect(controller.openChangePassword).toHaveBeenCalledWith(manyRolesUser);
    expect(controller.confirmDeleteUser).toHaveBeenCalledWith(manyRolesUser);
  });

  it('runs nothing from a user row a refresh removed while its menu was open', () => {
    mocks.menuData = manyRolesUser;
    const controller = makeController();
    const { rerender } = render(<UserManagementView controller={controller} />);
    const items = (mocks.menuProps?.items ?? []) as { id: string; onClick?: () => void }[];
    const remove = items.find((item) => item.id === 'delete');
    expect(remove).toBeDefined();

    rerender(<UserManagementView controller={{ ...controller, users: [externalUser] } as never} />);
    remove?.onClick?.();
    expect(controller.confirmDeleteUser).not.toHaveBeenCalled();
    mocks.menuData = undefined;
  });

  it('hides forbidden user actions and omits passwords for external users', () => {
    const { rerender } = render(
      <UserManagementView controller={makeController({ cap: readOnlyCapability })} />
    );
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument();
    expect(mocks.menuProps?.items).toEqual([]);

    mocks.menuData = externalUser;
    rerender(
      <UserManagementView
        controller={makeController({
          cap: { ...readOnlyCapability, canEditUser: true, canDeleteUser: true }
        })}
      />
    );
    expect(screen.queryByRole('button', { name: 'Change Password' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete User' })).toBeInTheDocument();

    // A listing mode, where the edit right is about the list rather than one identity. A
    // `self-only` capability with the mode-wide flag forced on would offer Change Password on a row
    // that is not the connected user; the case below asserts that `canEditRow` prevents it.
    mocks.menuData = passwordlessUser;
    rerender(
      <UserManagementView
        controller={makeController({ cap: { ...fullCapability, canDeleteUser: false } })}
      />
    );
    expect(screen.getByRole('button', { name: 'Change Password' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete User' })).not.toBeInTheDocument();

    // self-only: the edit right is "you may edit YOURSELF", so a row that is not the connected
    // user gets no Change Password even though `canEditUser` is true for the whole list.
    rerender(
      <UserManagementView
        controller={makeController({
          cap: {
            ...readOnlyCapability,
            canEditUser: true,
            connectedUser: { user: 'admin', db: 'admin' }
          }
        })}
      />
    );
    expect(screen.queryByRole('button', { name: 'Change Password' })).not.toBeInTheDocument();

    // ...and it comes back when the row IS the connected user.
    rerender(
      <UserManagementView
        controller={makeController({
          cap: {
            ...readOnlyCapability,
            canEditUser: true,
            connectedUser: { user: passwordlessUser.user, db: passwordlessUser.db }
          }
        })}
      />
    );
    expect(screen.getByRole('button', { name: 'Change Password' })).toBeInTheDocument();

    rerender(<UserManagementView controller={makeController({ users: [] })} />);
    expect(screen.getByText('No users found.')).toBeInTheDocument();
  });

  it('wires role filtering, creation, permission states, and role actions', () => {
    const blocked = makeController({
      activeView: 'roles',
      cap: readOnlyCapability
    });
    const { rerender } = render(<UserManagementView controller={blocked} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter roles' }), {
      target: { value: 'report' }
    });
    expect(blocked.setRoleSearch).toHaveBeenCalledWith('report');
    expect(
      screen.getByText('Browsing roles requires user-administration privileges on this connection.')
    ).toBeInTheDocument();

    rerender(
      <UserManagementView
        controller={makeController({ activeView: 'roles', roles: [], cap: fullCapability })}
      />
    );
    expect(screen.getByText('No roles found.')).toBeInTheDocument();

    mocks.menuData = customRole;
    const controller = makeController({ activeView: 'roles' });
    rerender(<UserManagementView controller={controller} />);
    fireEvent.click(screen.getByRole('button', { name: 'New Role' }));
    expect(controller.openCreateRole).toHaveBeenCalledOnce();
    // ONE chip in the grants column, and `custom` is a quiet mark beside the NAME rather than a
    // second badge. `built-in` is not drawn at all: on a self-hosted server it is the same fact as
    // `grants unknown`, on every row of the table.
    expect(screen.queryByText('built-in')).not.toBeInTheDocument();
    expect(screen.getByText('custom')).toBeInTheDocument();
    expect(screen.getByText('grants unknown')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions for read' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for reporter' }));
    fireEvent.contextMenu(screen.getByText('reporter').closest('tr')!);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Role' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Role' }));
    expect(controller.openEditRole).toHaveBeenCalledWith(customRole);
    expect(controller.confirmDeleteRole).toHaveBeenCalledWith(customRole);

    rerender(
      <UserManagementView
        controller={makeController({
          activeView: 'roles',
          cap: { ...fullCapability, canManageRoles: false }
        })}
      />
    );
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument();
  });
  /**
   * The detail, which opens UNDER the row rather than in a drawer beside it. `selectedRole` is a
   * prop here, so these cases are about the WIRING: that a row click reports the role, that the
   * block renders what the controller computed rather than recomputing it, and that the
   * direct/inherited distinction survives to the screen — the merge itself is covered in
   * `roleDetail.client.test.ts`.
   */
  /*
   * The row takes Enter and Space only for itself. On the actions button they belong to the
   * button, so the row's handler must not take them first and block the key.
   */
  it('leaves Enter on the actions button to the button', () => {
    const controller = makeController({ activeView: 'roles' });
    render(<UserManagementView controller={controller} />);

    const actions = screen.getByRole('button', { name: 'Actions for reporter' });
    const enter = fireEvent.keyDown(actions, { key: 'Enter' });
    const space = fireEvent.keyDown(actions, { key: ' ' });
    expect(controller.selectRole).not.toHaveBeenCalled();
    // Neither key is blocked: both reach the button.
    expect(enter).toBe(true);
    expect(space).toBe(true);

    fireEvent.keyDown(actions.closest('tr')!, { key: 'Enter' });
    expect(controller.selectRole).toHaveBeenCalledWith(customRole);
  });

  it('opens the role detail under the row and renders what it was given', () => {
    const controller = makeController({ activeView: 'roles' });
    const { rerender } = render(<UserManagementView controller={controller} />);

    // Closed until something is selected: no detail row, and the row is not marked.
    expect(screen.queryByTestId('role-detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('role-detail-row')).not.toBeInTheDocument();
    // THE ROW is the control, not a button in its first cell: a click anywhere in it selects. The
    // `type` cell is deliberately not the name cell, so the click lands outside the first cell.
    const row = document.querySelector('[data-role-key="shop.reporter"]') as HTMLElement;
    fireEvent.click(row.querySelectorAll('td')[1]!);
    expect(controller.selectRole).toHaveBeenCalledWith(customRole);

    const open = makeController({
      activeView: 'roles',
      selectedRole: customRole,
      rolePrivileges: [
        {
          label: 'shop.*',
          actions: [
            { action: 'find', inherited: true },
            { action: 'insert', inherited: false }
          ]
        }
      ],
      roleActionCount: 2,
      roleInheritedCount: 1,
      roleMembers: {
        users: [{ user: 'reader', db: 'shop' }],
        roles: [{ role: 'analyst', db: 'shop' }]
      }
    });
    rerender(<UserManagementView controller={open} />);

    const panel = screen.getByTestId('role-detail');
    // It spans the whole table, so it needs no width of its own at any panel size.
    const cell = screen.getByTestId('role-detail-row').querySelector('td');
    // Four columns, not five: the detail names what a role inherits one line below the row, so
    // there is no `inherits` count column.
    expect(cell).toHaveAttribute('colspan', '4');
    expect(panel).toHaveTextContent('shop.*');
    expect(panel).toHaveTextContent('find');
    expect(panel).toHaveTextContent('insert');
    // The counts are the controller's, and the inherited half only appears when non-zero. The
    // resource count is what caps the section: `root` is 482 actions over 25 resources.
    expect(panel).toHaveTextContent('2 actions in 1 resources, 1 inherited');
    expect(panel).toHaveTextContent('shop.reader');
    expect(panel).toHaveTextContent('shop.analyst');
    // `find` is inherited and `insert` is not. The pane says so through its title.
    expect(screen.getByTitle('inherited from a subordinate role')).toHaveTextContent('find');
    expect(screen.getByTitle('granted here')).toHaveTextContent('insert');
    // The row is a disclosure, so it says so.
    const openRow = document.querySelector('[data-role-key="shop.reporter"]') as HTMLElement;
    expect(openRow).toHaveAttribute('aria-expanded', 'true');

    // Escape closes it without moving focus off the row. Enter and Space toggle, so Escape is the
    // one key that cannot re-open what it just closed.
    fireEvent.keyDown(openRow, { key: 'Escape' });
    expect(open.closeRoleDetail).toHaveBeenCalledOnce();
  });

  it('says the neutral thing when a role grants nothing and nothing holds it', () => {
    render(
      <UserManagementView
        controller={makeController({
          activeView: 'roles',
          selectedRole: customRole,
          roleActionCount: 0
        })}
      />
    );
    const panel = screen.getByTestId('role-detail');
    expect(panel).toHaveTextContent('This role grants nothing.');
    expect(panel).toHaveTextContent('No users or roles reference it.');
    // `customRole` inherits nothing, and the count section drops the inherited clause.
    expect(panel).toHaveTextContent('Nothing — its privileges are its own.');
    // And the heading carries NO count when there is nothing to count: "· 0 actions" above
    // "This role grants nothing." is one fact with two carriers.
    expect(panel).toHaveTextContent('Effective privileges');
    expect(panel).not.toHaveTextContent('0 actions');
    expect(panel).not.toHaveTextContent('inherited');
  });

  it('shows the pane loading and error states instead of its body', () => {
    const { rerender } = render(
      <UserManagementView
        controller={makeController({
          activeView: 'roles',
          selectedRole: customRole,
          roleDetailIsLoading: true
        })}
      />
    );
    expect(screen.getByTestId('role-detail')).not.toHaveTextContent('effective privileges');

    rerender(
      <UserManagementView
        controller={makeController({
          activeView: 'roles',
          selectedRole: customRole,
          roleDetailError: 'not authorized on shop to execute rolesInfo'
        })}
      />
    );
    const panel = screen.getByTestId('role-detail');
    expect(panel).toHaveTextContent('not authorized on shop to execute rolesInfo');
    expect(panel).not.toHaveTextContent('effective privileges');
  });
});

describe('UserManagementView — opening a row menu is inert', () => {
  /**
   * A right-click opens the user menu and the role menu, and the highlight reads every row. No
   * controller action may run: no edit, no password change, no delete confirm and no refetch, so no
   * read or write reaches the server.
   */
  it.each([
    ['a user', 'users', manyRolesUser, 'analyst'],
    ['a role', 'roles', customRole, 'reporter']
  ] as const)(
    'opens the menu on %s and reads every row with no action',
    (_label, view, row, text) => {
      const controller = makeController({ activeView: view });
      const { rerender } = render(<UserManagementView controller={controller} />);
      const before = mockCallsOf(controller);

      fireEvent.contextMenu(screen.getByText(text).closest('tr')!);
      expect(mocks.openMenu).toHaveBeenCalledTimes(1);
      // The stubbed `useContextMenu` holds no state: the case sets what the open stores, and new
      // lists render the memoised table again with it.
      mocks.menuData = row;
      mocks.menuOpen = true;
      rerender(
        <UserManagementView
          controller={{ ...controller, users: [...controller.users], roles: [...controller.roles] }}
        />
      );
      const items = mocks.menuProps?.items ?? [];
      expect(highlightEveryRow([{ items }])).toBeGreaterThanOrEqual(2);

      expect(mockCallsOf(controller)).toEqual(before);
    }
  );
});
