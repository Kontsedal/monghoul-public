import {
  classifyMongoRole,
  highestRisk,
  type RoleRisk
} from '@renderer/features/userManagement/roleRisk';
import type { MongoPrivilege, RoleRef } from '@shared/types';
import type React from 'react';
import { MdAdminPanelSettings, MdEdit, MdHelpOutline, MdVisibility } from 'react-icons/md';

/**
 * One role chip; its glyph shows the grade from `roleRisk.ts`. The chip is the cluster monitor's
 * soft chip (`bg-background-tertiary`, no edge, neutral label), because a table of status-coloured
 * boxes would be louder than the grade. The label is `--color-foreground`, so `Badge`'s rule
 * against coloured labels on fills holds; `themeContrast.client.test.ts` holds the text at 4.5:1 and the
 * status icons at 3:1 there. The glyph must stay: its four shapes carry the grade without relying
 * on colour, and the `title` and a hidden word repeat it.
 */
const RISK_STYLE: Record<RoleRisk, { color: string; icon: React.ReactNode }> = {
  // A custom role with no loaded grants. The question mark says that nothing is known yet.
  unknown: {
    color: 'var(--color-foreground-secondary)',
    icon: <MdHelpOutline size={11} aria-hidden="true" />
  },
  read: { color: 'var(--color-info)', icon: <MdVisibility size={10} aria-hidden="true" /> },
  write: { color: 'var(--color-warning)', icon: <MdEdit size={10} aria-hidden="true" /> },
  admin: {
    color: 'var(--color-error)',
    icon: <MdAdminPanelSettings size={11} aria-hidden="true" />
  }
};

/**
 * The grade as a word. The roles table prints it, because the row already prints the role name
 * one cell to the left.
 *
 * The words are not the tier names. The tier `read` put the text "read" twice in the row of the
 * built-in role named `read`. `read-only`, `writes` and `admin` cannot collide with a built-in
 * role name.
 */
const RISK_WORD: Record<RoleRisk, string> = {
  unknown: 'grants unknown',
  read: 'read-only',
  write: 'writes',
  admin: 'admin'
};

/** The shared chip box. `mono` is for an identifier such as a role name. */
function RiskChip({
  risk,
  title,
  mono = false,
  children
}: {
  risk: RoleRisk;
  title: string;
  mono?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const style = RISK_STYLE[risk];
  return (
    <span
      className={`inline-flex max-w-full min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-10 font-medium whitespace-nowrap bg-background-tertiary text-foreground ${
        mono ? 'font-mono' : ''
      }`}
      title={title}
      data-testid="role-chip"
      data-risk={risk}
    >
      <span className="inline-flex shrink-0" style={{ color: style.color }}>
        {style.icon}
      </span>
      {/* The chip gives way before its cell does. The `title` holds the full value. */}
      <span className="truncate min-w-0">{children}</span>
    </span>
  );
}

export function RoleRiskChip({
  role,
  privileges
}: {
  role: RoleRef;
  privileges?: MongoPrivilege[];
}): React.JSX.Element {
  const { risk, summary } = classifyMongoRole(role, privileges);
  return (
    <RiskChip risk={risk} title={summary}>
      {RISK_WORD[risk]}
    </RiskChip>
  );
}

/**
 * The `+N` chip for the roles that did not fit. Its glyph is the loudest grade it hides.
 *
 * The caller sorts the roles loudest first before it truncates, so this glyph is a second guard.
 */
export function HiddenRolesBadge({ hidden }: { hidden: RoleRef[] }): React.JSX.Element {
  const risk = highestRisk(hidden);
  return (
    <RiskChip risk={risk} mono title={hidden.map((r) => `${r.role}@${r.db}`).join(', ')}>
      +{hidden.length}
      <span className="sr-only">more, the highest is {RISK_WORD[risk]}</span>
    </RiskChip>
  );
}

export function RoleBadge({
  role,
  showDb,
  privileges
}: {
  role: RoleRef;
  /**
   * Draw the `@db` part. The users table leaves it out when the role is on the user's own
   * authentication database.
   */
  showDb: boolean;
  /**
   * Present only for a role whose detail was fetched. `undefined` does not mean "no privileges":
   * a custom role stays `unknown`.
   */
  privileges?: MongoPrivilege[];
}): React.JSX.Element {
  const { risk, summary } = classifyMongoRole(role, privileges);
  return (
    <RiskChip risk={risk} mono title={showDb ? `${summary}@${role.db}` : summary}>
      {role.role}
      {/* One chip, two tiers: the role name is the fact, the database says where it applies. */}
      {showDb && <span className="text-foreground-secondary">@{role.db}</span>}
      <span className="sr-only">, {RISK_WORD[risk]}</span>
    </RiskChip>
  );
}
