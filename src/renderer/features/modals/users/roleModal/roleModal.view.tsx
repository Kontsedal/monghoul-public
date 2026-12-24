import {
  GroupedCheckList,
  type GroupedCheckListGroup
} from '@renderer/components/groupedCheckList';
import type { RoleModalController } from '@renderer/features/modals/users/roleModal/roleModal.types';
import { ResourcePicker } from '@renderer/features/userManagement/components/resourcePicker';
import { RolePicker } from '@renderer/features/userManagement/components/rolePicker';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { isKnownMongoAction } from '@shared/atlas';
import { PRIVILEGE_ACTION_CATALOG } from '@shared/privilegeActions';
import { memo } from 'react';
import { MdAdd, MdDeleteOutline, MdKey, MdShield } from 'react-icons/md';
import { ShellPreview } from '../shellPreview';

type Controller = RoleModalController;

const ACTION_GROUPS: GroupedCheckListGroup[] = PRIVILEGE_ACTION_CATALOG.map((g) => ({
  id: g.group,
  label: g.group,
  items: g.actions.map((a) => ({ value: a, label: a }))
}));
const ACTIONS_BY_GROUP = new Map(PRIVILEGE_ACTION_CATALOG.map((g) => [g.group, g.actions]));

/**
 * The same catalog, narrowed to the actions Atlas can actually grant.
 *
 * The Atlas action set is a SUBSET of self-hosted MongoDB's (`pitfalls/atlas-user-management.md`),
 * so anything not in `MONGO_TO_ATLAS_ACTION` has no Atlas equivalent and would come back from the
 * API as a mapped 400. A group that loses every action disappears rather than rendering an empty
 * header.
 *
 * Computed once at module scope: both catalogs are constants, so this is not per-render work.
 */
const ATLAS_ACTION_GROUPS: GroupedCheckListGroup[] = PRIVILEGE_ACTION_CATALOG.map((g) => ({
  id: g.group,
  label: g.group,
  items: g.actions.filter(isKnownMongoAction).map((a) => ({ value: a, label: a }))
})).filter((g) => g.items.length > 0);
const ATLAS_ACTIONS_BY_GROUP = new Map(
  PRIVILEGE_ACTION_CATALOG.map((g) => [g.group, g.actions.filter(isKnownMongoAction)])
);

export const RoleModalView = memo(function RoleModalView({ c }: { c: Controller }) {
  const readOnlyIdentity = c.mode !== 'create';
  return (
    <Modal
      dismissable={!c.isPending}
      title={c.mode === 'create' ? 'Create Role' : 'Edit Role'}
      size="md"
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: c.connectionName ?? 'Connection' },
            { label: c.db || 'admin', highlight: true }
          ]}
        />

        <FormSection title="Role" icon={MdShield}>
          <FormField label="Role name">
            <Input
              inputSize="sm"
              className="font-mono"
              value={c.roleName}
              onChange={(e) => c.setRoleName(e.target.value)}
              disabled={readOnlyIdentity}
              placeholder="e.g. reporting"
            />
          </FormField>
          <FormField
            label="Database"
            description="Roles that grant cluster / cross-database / anyResource privileges must live on the admin database."
          >
            <Input
              inputSize="sm"
              className="font-mono"
              value={c.db}
              onChange={(e) => c.setDb(e.target.value)}
              disabled={readOnlyIdentity}
              placeholder="admin"
            />
          </FormField>
        </FormSection>

        <FormSection title="Privileges" icon={MdKey}>
          {c.privRows.length === 0 && (
            <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
              No privileges yet. Add one to grant actions on a resource, or rely on inherited roles
              below.
            </p>
          )}
          {c.privRows.map((row, idx) => (
            <div
              key={row.id}
              className="rounded-md border p-3 space-y-2"
              style={{ borderColor: 'var(--color-border)' }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="text-10 font-mono"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  Privilege {idx + 1} · {row.actions.length} actions
                </span>
                <Button
                  type="button"
                  variant="dangerGhost"
                  size="xs"
                  onClick={() => c.removeRow(row.id)}
                  aria-label="Remove privilege"
                  title="Remove privilege"
                >
                  <MdDeleteOutline size={15} aria-hidden="true" />
                </Button>
              </div>
              <ResourcePicker
                value={row.resource}
                roleDb={c.db}
                onChange={(r) => c.setRowResource(row.id, r)}
                allowAnyResource={!c.isAtlasManaged}
              />
              <GroupedCheckList
                groups={c.isAtlasManaged ? ATLAS_ACTION_GROUPS : ACTION_GROUPS}
                selected={new Set(row.actions)}
                onToggle={(a) => c.toggleRowAction(row.id, a)}
                onToggleGroup={(g, next) =>
                  c.toggleRowGroup(
                    row.id,
                    (c.isAtlasManaged ? ATLAS_ACTIONS_BY_GROUP : ACTIONS_BY_GROUP).get(g) ?? [],
                    next
                  )
                }
                defaultCollapsed
                maxHeight={220}
              />
            </div>
          ))}
          {/* The same control as Add scope in the user modal: a secondary button, so it answers
              the pointer and does not spend the action colour on a button that is not the
              modal's action. */}
          <Button type="button" variant="secondary" size="sm" onClick={c.addRow}>
            <MdAdd size={14} aria-hidden="true" />
            Add privilege
          </Button>
        </FormSection>

        <FormSection title="Inherited roles" icon={MdShield}>
          <RolePicker
            availableRoles={c.availableRoles}
            value={c.inheritedRoles}
            onChange={c.setInheritedRoles}
          />
        </FormSection>

        {c.db !== 'admin' && (
          <AlertBox variant="info">
            This role lives on <span className="font-mono">{c.db || 'admin'}</span>, so it can only
            grant privileges on that database and inherit roles from it. Create it on{' '}
            <span className="font-mono">admin</span> for cluster-wide scope.
          </AlertBox>
        )}

        <ShellPreview command={c.shellCommand} onCopy={c.copyShellCommand} />
      </ModalContent>

      <ModalFooter onCancel={() => c.closeModal(c.modalId)} loading={c.isPending}>
        <Button
          onClick={c.submit}
          variant="primary"
          size="sm"
          disabled={!c.canSubmit || c.isPending}
        >
          {c.mode === 'create' ? 'Create Role' : 'Save Changes'}
        </Button>
      </ModalFooter>
    </Modal>
  );
});
