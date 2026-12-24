/**
 * The Roles table and the row that opens its detail (`roleDetail.tsx`). No `inherits` column: it is
 * `0` for nearly every built-in role, and the detail names the roles in words. So four columns fit
 * the tab's 320px floor; fixed controls and closed word sets are sized to content, and only content
 * with no width of its own takes a share. It shares only its chrome with the users table
 * (`tableChrome.tsx`).
 */

import { Menu, type MenuItem, useContextMenu } from '@renderer/components/menu';
import { useOptionalToast } from '@renderer/components/toast';
import {
  roleActionHandlers,
  USER_MANAGEMENT_ACTION_REGISTRY,
  userManagementRows
} from '@renderer/features/userManagement/userManagement.actions';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import type { MongoRole } from '@shared/types';
import { Fragment, memo, useMemo, useRef } from 'react';
import { MdChevronRight, MdMoreVert } from 'react-icons/md';
import { RoleRiskChip } from './roleBadge';
import { EmptyState, th } from './tableChrome';

export interface RoleRowActions {
  onEdit: (role: MongoRole) => void;
  onDelete: (role: MongoRole) => void;
}

const RoleRow = memo(function RoleRow({
  role,
  showActions,
  selected,
  onSelect,
  onClose,
  onMenu
}: {
  role: MongoRole;
  showActions: boolean;
  selected: boolean;
  onSelect: (role: MongoRole) => void;
  onClose: () => void;
  onMenu: (e: React.MouseEvent, role: MongoRole) => void;
}) {
  const actionable = showActions && !role.isBuiltin;
  return (
    /*
     * THE ROW is the control, not a button inside its first cell: a click anywhere on it must act,
     * because the row carries `cursor-pointer`. The row takes the click, Enter and Space, and one
     * tab stop; the actions button in the last cell stops propagation in `useContextMenu`'s
     * `open`, so it does not select on its way to opening the menu.
     *
     * It is a DISCLOSURE, because the detail opens under it, so it says `aria-expanded`.
     * `guides/ui-guide.md` lists a missing `aria-expanded` among the accessibility marks of a
     * generated control.
     */
    <tr
      data-testid="role-row"
      data-role-key={`${role.db}.${role.role}`}
      className="border-t cursor-pointer"
      tabIndex={0}
      aria-expanded={selected}
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: selected ? 'var(--color-selection)' : undefined
      }}
      onClick={() => onSelect(role)}
      onKeyDown={(e) => {
        // The row's own Enter and Space only: on the actions button they are the button's.
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          onSelect(role);
        }
        /* Escape closes an open row without moving focus off it, which is what a disclosure owes
           the keyboard. Enter and Space toggle, so Escape is the only key that cannot re-open. */
        if (e.key === 'Escape' && selected) {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={actionable ? (e) => onMenu(e, role) : undefined}
    >
      <td className="px-3 py-1.5">
        <span className="flex items-center gap-1 min-w-0">
          <MdChevronRight
            size={13}
            aria-hidden="true"
            className="shrink-0 transition-transform motion-reduce:transition-none"
            style={{
              color: 'var(--color-foreground-tertiary)',
              transform: selected ? 'rotate(90deg)' : undefined
            }}
          />
          <span
            className="font-mono text-xs truncate min-w-0"
            style={{ color: 'var(--color-foreground)' }}
            title={`${role.db}.${role.role}`}
          >
            {role.role}
          </span>
          {/*
            `custom` is shown and `built-in` is not, which is the asymmetry doing the work: a
            server lists about fifteen built-ins and a handful of roles the team wrote, so the
            rare one is the one worth a mark. It also explains why only these rows carry a menu.
          */}
          {!role.isBuiltin && (
            <span
              className="text-10 shrink-0"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              title="A role this deployment defines, rather than one MongoDB ships"
            >
              custom
            </span>
          )}
        </span>
      </td>
      <td className="px-3 py-1.5">
        {/*
          ONE chip: a `built-in` or `custom` mark would repeat the grade on a self-hosted server.
          `listRoles` sends no `showPrivileges`, so a custom role arrives ungraded and reads
          `grants unknown` while every built-in is graded from its name. Two marks for one fact
          is what `guides/ui-guide.md` principle 1 rules out.
        */}
        <RoleRiskChip role={{ role: role.role, db: role.db }} privileges={role.privileges} />
      </td>
      <td className="px-3 py-1.5">
        <span className="font-mono text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
          {role.db}
        </span>
      </td>
      {showActions && (
        <td className="px-2 py-1.5 text-right">
          {actionable && (
            <button
              type="button"
              onClick={(e) => onMenu(e, role)}
              className="p-1 rounded transition-colors hover:bg-hover hover:text-foreground"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              aria-label={`Actions for ${role.role}`}
            >
              <MdMoreVert size={16} />
            </button>
          )}
        </td>
      )}
    </tr>
  );
});

export const RolesTable = memo(function RolesTable({
  roles,
  canList,
  canManage,
  selectedKey,
  onSelect,
  onClose,
  actions,
  detail
}: {
  roles: MongoRole[];
  canList: boolean;
  canManage: boolean;
  /** `db.role` of the open row, or `null`. */
  selectedKey: string | null;
  onSelect: (role: MongoRole) => void;
  onClose: () => void;
  actions: RoleRowActions;
  /** What to draw under the open row. Built by the view, which holds the detail reads. */
  detail: React.ReactNode;
}) {
  const menu = useContextMenu<MongoRole>();
  // A row a refresh removed while its menu is open runs nothing.
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const toast = useOptionalToast();
  const actionMenu = useMemo(
    () =>
      createActionMenu({
        registry: USER_MANAGEMENT_ACTION_REGISTRY,
        handlers: roleActionHandlers(actions),
        kindOf: (target) => target.kind,
        isLive: (target) =>
          target.kind === 'role' &&
          rolesRef.current.some((r) => r.role === target.role.role && r.db === target.role.db),
        ...(toast ? { toast } : {})
      }),
    [actions, toast]
  );
  const menuItems = useMemo<MenuItem[]>(() => {
    const r = menu.data;
    if (!r) return [];
    const rows = userManagementRows(actionMenu, { kind: 'role', role: r }, [
      ['edit', 'mongodb.role.edit'],
      ['delete', 'mongodb.role.delete']
    ]);
    return toMenuSections([{ id: 'role', items: rows }])[0]!.items;
  }, [menu.data, actionMenu]);

  if (!canList) {
    return (
      <EmptyState label="Browsing roles requires user-administration privileges on this connection." />
    );
  }
  if (roles.length === 0) {
    return <EmptyState label="No roles found." />;
  }
  return (
    <>
      <table className="w-full text-xs" style={{ tableLayout: 'fixed' }}>
        {/*
          The GRANTS column is sized to its content rather than to a share of the table, because
          its content is a CLOSED SET: `RISK_WORD` has exactly four values and the longest is
          `grants unknown`, which needs 100px with its glyph. A percentage overflows a narrow
          table. `rem` rather than `px` so it tracks the theme's base size, as the chip's own
          `text-10` does.

          The role column is `auto` and absorbs whatever is left, so nothing is over-subscribed.
        */}
        <colgroup>
          <col />
          <col style={{ width: '8rem' }} />
          <col style={{ width: canManage ? '23%' : '25%' }} />
          {/* Sized to its content, like the grants column above: a fixed 24px button in `px-2`
              is 40px whatever the table is. */}
          {canManage && <col style={{ width: '2.5rem' }} />}
        </colgroup>
        <thead
          className="sticky top-0 z-10"
          style={{ backgroundColor: 'var(--color-background-secondary)' }}
        >
          <tr style={{ color: 'var(--color-foreground-tertiary)' }}>
            <th className={th}>Role</th>
            {/* `Grants`, not `Type`: the column holds the risk grade, and the header says what
                the chip under it says. */}
            <th className={th}>Grants</th>
            <th className={th}>Database</th>
            {canManage && <th className={th} />}
          </tr>
        </thead>
        <tbody>
          {roles.map((r) => {
            const key = `${r.db}.${r.role}`;
            const open = selectedKey === key;
            return (
              <Fragment key={key}>
                <RoleRow
                  role={r}
                  showActions={canManage}
                  selected={open}
                  onSelect={onSelect}
                  onClose={onClose}
                  onMenu={menu.open}
                />
                {/*
                  The detail spans every column, so it needs no width of its own and there is no
                  second layout below a floor.
                */}
                {open && (
                  <tr data-testid="role-detail-row">
                    <td className="p-0" colSpan={canManage ? 4 : 3}>
                      {detail}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <Menu
        open={menu.isOpen}
        position={menu.position}
        onClose={menu.close}
        items={menuItems}
        portal
      />
    </>
  );
});
