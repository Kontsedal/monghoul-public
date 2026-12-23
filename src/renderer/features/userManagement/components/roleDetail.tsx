/**
 * What a selected role can do and who holds it, drawn under its row. Effective privileges
 * (MongoDB's `inheritedPrivileges`, flattened across inheritance), each action marked direct or
 * inherited, answer what it can do and why. Members (users holding it, roles inheriting it) answer
 * what breaks if it is dropped.
 *
 * An inline block rather than a side pane: a pane squeezes the table in a narrow panel where `bun
 * run layout:check` cannot see it. Built-in roles grant many actions (`root` has 25 resource groups
 * and 482 actions), so each resource is a disclosure with its action count.
 */

import type { MergedPrivilege } from '@renderer/features/userManagement/roleDetail';
import { Loader } from '@renderer/primitives/feedback/loader';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import type { MongoRole, RoleMembers } from '@shared/types';
import { memo } from 'react';
import { RoleBadge } from './roleBadge';

const sectionLabel = 'text-10 font-mono mb-1.5 block';

/**
 * Below this many actions the whole role fits without a fight, so every group opens.
 *
 * Derived rather than picked: an action chip is about 16px tall and the groups lay out about six
 * to a line in the width an inline row gives them, so 24 actions is four lines — about the height
 * of the two table rows the block displaces. `readWrite` at 46 and everything above it collapses;
 * a small custom role, which is most of what anyone writes, opens.
 */
const OPEN_BY_DEFAULT_BELOW = 24;

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className={sectionLabel} style={{ color: 'var(--color-foreground-tertiary)' }}>
        {label}
      </span>
      {children}
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
      {children}
    </span>
  );
}

/** One section's own wait, at the height of a short answer so the block does not jump. */
function SectionLoader() {
  return (
    <div className="flex items-center h-6">
      <Loader size="small" />
    </div>
  );
}

/**
 * One resource and everything it grants.
 *
 * The summary carries the resource and its action COUNT, which is the whole cap: `root` reads as
 * 25 lines naming 25 resources rather than 482 chips naming nothing. The resource label is a
 * MongoDB identifier, so it takes the monospace family and no `text-transform` — the casing rule
 * in `guides/ui-guide.md`, which a `heading` disclosure would break by upper-casing it.
 */
function ResourceGroup({
  privilege,
  defaultOpen
}: {
  privilege: MergedPrivilege;
  defaultOpen: boolean;
}) {
  const direct = privilege.actions.filter((a) => !a.inherited).length;
  return (
    <Disclosure
      defaultOpen={defaultOpen}
      bodyClassName="mt-1"
      summary={
        <span className="flex items-baseline justify-between gap-2 min-w-0">
          <span
            className="font-mono text-10 truncate"
            style={{ color: 'var(--color-foreground-secondary)' }}
            title={privilege.label}
          >
            {privilege.label}
          </span>
          {/* Right-aligned and tabular, so sixteen resources read as a column of counts rather
              than sixteen ragged lines. `guides/tab-conventions.md` gives a status figure the
              numeric family. */}
          <span
            className="text-10 font-mono tabular-nums shrink-0"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {privilege.actions.length}
            {direct > 0 && privilege.actions.length !== direct ? ` · ${direct} here` : ''}
          </span>
        </span>
      }
    >
      <div className="flex flex-wrap gap-1">
        {privilege.actions.map((a) => (
          <span
            key={a.action}
            className="font-mono text-10 px-1 py-0.5 rounded"
            title={a.inherited ? 'inherited from a subordinate role' : 'granted here'}
            style={{
              color: a.inherited ? 'var(--color-foreground-tertiary)' : 'var(--color-foreground)',
              backgroundColor: 'var(--color-background-tertiary)',
              fontStyle: a.inherited ? 'italic' : undefined
            }}
          >
            {a.action}
          </span>
        ))}
      </div>
    </Disclosure>
  );
}

export const RoleDetail = memo(function RoleDetail({
  role,
  privileges,
  actionCount,
  inheritedCount,
  members,
  isLoading,
  membersIsLoading,
  error
}: {
  role: MongoRole;
  privileges: MergedPrivilege[];
  actionCount: number;
  inheritedCount: number;
  members: RoleMembers | null;
  /** The single-role read. Gates the privileges section only. */
  isLoading: boolean;
  /** The reverse lookup, which is the slow one. Gates `Held by` only. */
  membersIsLoading: boolean;
  error: string | null;
}) {
  const memberUsers = members?.users ?? [];
  const memberRoles = members?.roles ?? [];
  const openGroups = actionCount > 0 && actionCount <= OPEN_BY_DEFAULT_BELOW;

  if (error) {
    return (
      <div
        data-testid="role-detail"
        className="px-3 py-3"
        style={{ backgroundColor: 'var(--color-background-secondary)' }}
      >
        <Muted>{error}</Muted>
      </div>
    );
  }

  return (
    /*
     * ONE grouping mark, and it is the tint: a tint plus a left rule plus a rounded corner is three
     * marks saying "these belong together", and `guides/ui-guide.md` names the coloured left rule
     * by itself.
     */
    <div
      data-testid="role-detail"
      /* `pl-7` puts it under the role NAME rather than under the chevron, so the block reads as
         that row's answer. It is the row's own `px-3` plus the 13px chevron and its gap. */
      className="pl-7 pr-3 py-3 flex flex-col gap-4"
      style={{ backgroundColor: 'var(--color-background-secondary)' }}
    >
      {/*
       * EACH SECTION WAITS FOR ITS OWN READ.
       *
       * One `isLoading` over the block would hold a spinner until the slower read,
       * `getRoleMembers`, landed. `Inherits` needs no read: `role.inheritedRoles` arrives with the
       * list entry, so it paints in the frame the row opens in.
       */}
      <Section label="Inherits">
        {role.inheritedRoles.length === 0 ? (
          <Muted>Nothing — its privileges are its own.</Muted>
        ) : (
          <div className="flex flex-wrap gap-1">
            {role.inheritedRoles.map((r) => (
              <RoleBadge key={`${r.db}.${r.role}`} role={r} showDb={r.db !== role.db} />
            ))}
          </div>
        )}
      </Section>

      <Section
        label={
          isLoading
            ? 'Effective privileges'
            : privileges.length === 0
              ? 'Effective privileges'
              : inheritedCount > 0
                ? `Effective privileges · ${actionCount} actions in ${privileges.length} resources, ${inheritedCount} inherited`
                : `Effective privileges · ${actionCount} actions in ${privileges.length} resources`
        }
      >
        {isLoading ? (
          <SectionLoader />
        ) : privileges.length === 0 ? (
          <Muted>This role grants nothing.</Muted>
        ) : (
          /*
           * CAPPED, because `Disclosure` gives its summary `flex-1` and puts the chevron after
           * it. Across the whole table that left every group's control about 1900px from the
           * label it controls, which is a row you cannot read as one thing. 24rem holds
           * `admin.system.backup_users` — the longest resource label a real `restore` produces,
           * at 25 characters — plus its count and the chevron; anything longer truncates and
           * keeps its `title`. It is a max, so a narrow panel still uses everything it has.
           */
          <div className="flex flex-col gap-1 max-w-sm">
            {privileges.map((p) => (
              <ResourceGroup key={p.label} privilege={p} defaultOpen={openGroups} />
            ))}
          </div>
        )}
      </Section>

      <Section label="Held by">
        {membersIsLoading ? (
          <SectionLoader />
        ) : memberUsers.length === 0 && memberRoles.length === 0 ? (
          <Muted>No users or roles reference it.</Muted>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {memberUsers.map((u) => (
              <span
                key={`${u.db}.${u.user}`}
                className="font-mono text-10"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {u.db}.{u.user}
              </span>
            ))}
            {memberRoles.map((r) => (
              <span
                key={`role-${r.db}.${r.role}`}
                className="font-mono text-10"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {r.db}.{r.role} <Muted>(role)</Muted>
              </span>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
});
