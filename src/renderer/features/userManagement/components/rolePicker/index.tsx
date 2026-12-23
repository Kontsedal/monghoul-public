import { Badge } from '@renderer/primitives/display/badge';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import type { MongoRole, RoleRef } from '@shared/types';
import { memo, useMemo } from 'react';
import { MdClose } from 'react-icons/md';

const SEP = '\u0000';
const keyOf = (r: { role: string; db: string }) => `${r.role}${SEP}${r.db}`;

interface RolePickerProps {
  /** Roles available to assign (built-in + custom, across databases). */
  availableRoles: MongoRole[];
  value: RoleRef[];
  onChange: (roles: RoleRef[]) => void;
  disabled?: boolean;
}

/**
 * Assign roles to a user (or inherit into a role): a searchable add-control plus
 * removable chips. Built-in roles read neutral; custom roles are accented. Each
 * chip carries its owning db explicitly (`role@db`).
 */
export const RolePicker = memo(function RolePicker({
  availableRoles,
  value,
  onChange,
  disabled = false
}: RolePickerProps) {
  const selectedKeys = useMemo(() => new Set(value.map(keyOf)), [value]);

  const builtinByKey = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const r of availableRoles) m.set(keyOf(r), r.isBuiltin);
    return m;
  }, [availableRoles]);

  const options = useMemo<SelectOption[]>(
    () =>
      availableRoles
        .filter((r) => !selectedKeys.has(keyOf(r)))
        .map((r) => ({
          value: keyOf(r),
          label: r.role,
          // The kind is in words. No colour dot: built-in or custom is a kind, not a state,
          // and the dot is the mark a connection colour wears, as in the roles table.
          description: `${r.db} · ${r.isBuiltin ? 'built-in' : 'custom'}`
        })),
    [availableRoles, selectedKeys]
  );

  const addRole = (key: string) => {
    const [role, db] = key.split(SEP);
    if (!role || !db || selectedKeys.has(key)) return;
    onChange([...value, { role, db }]);
  };

  const removeRole = (r: RoleRef) => onChange(value.filter((x) => keyOf(x) !== keyOf(r)));

  return (
    <div className="space-y-2">
      <Select
        options={options}
        value=""
        onChange={addRole}
        searchable
        selectSize="sm"
        placeholder={
          disabled
            ? 'Roles unavailable'
            : options.length === 0
              ? 'All roles assigned'
              : 'Add a role…'
        }
        disabled={disabled || options.length === 0}
      />
      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((r) => {
            const builtin = builtinByKey.get(keyOf(r)) ?? false;
            return (
              // Every chip here is a role the user chose, so all of them look alike; the kind
              // is in the title.
              <Badge
                key={keyOf(r)}
                variant="neutral"
                size="sm"
                mono
                title={`${r.role}@${r.db} · ${builtin ? 'built-in' : 'custom'} role`}
              >
                {r.role}
                <span style={{ opacity: 0.6 }}>@{r.db}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => removeRole(r)}
                    className="ml-1 -mr-0.5 opacity-70 hover:opacity-100"
                    aria-label={`Remove ${r.role}`}
                  >
                    <MdClose size={12} />
                  </button>
                )}
              </Badge>
            );
          })}
        </div>
      ) : (
        <p className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          No roles assigned yet.
        </p>
      )}
    </div>
  );
});
