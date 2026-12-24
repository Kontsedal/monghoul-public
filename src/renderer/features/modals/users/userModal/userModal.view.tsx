import type { UserModalController as Controller } from '@renderer/features/modals/users/userModal/userModal.types';
import { RolePicker } from '@renderer/features/userManagement/components/rolePicker';
import { Badge } from '@renderer/primitives/display/badge';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type { AtlasUserScope } from '@shared/types';
import { memo } from 'react';
import { MdAdd, MdCloudQueue, MdDeleteOutline, MdLock, MdPerson, MdShield } from 'react-icons/md';
import { ShellPreview } from '../shellPreview';

const TITLE: Record<Controller['mode'], string> = {
  create: 'Create User',
  edit: 'Edit User',
  password: 'Change Password'
};

const SUBMIT_LABEL: Record<Controller['mode'], string> = {
  create: 'Create User',
  edit: 'Save Changes',
  password: 'Change Password'
};

function PasswordField({
  c,
  label,
  placeholder
}: {
  c: Controller;
  label: string;
  placeholder: string;
}) {
  return (
    <FormField label={label}>
      <div className="flex items-center gap-2">
        <Input
          inputSize="sm"
          type={c.revealPassword ? 'text' : 'password'}
          className="font-mono"
          value={c.password}
          onChange={(e) => c.setPassword(e.target.value)}
          placeholder={placeholder}
        />
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => c.setRevealPassword(!c.revealPassword)}
        >
          {c.revealPassword ? 'Hide' : 'Show'}
        </Button>
        <Button size="sm" variant="secondary" type="button" onClick={c.generatePassword}>
          Generate
        </Button>
      </div>
    </FormField>
  );
}

export const UserModalView = memo(function UserModalView({ c }: { c: Controller }) {
  const isExternal = c.authDb === '$external';
  return (
    <Modal dismissable={!c.isPending} title={TITLE[c.mode]} size="md">
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: c.connectionName ?? 'Connection' },
            { label: c.authDb || 'admin', highlight: true }
          ]}
        />

        <FormSection title="Identity" icon={MdPerson}>
          <FormField
            label="Username"
            description={c.mode === 'create' ? undefined : 'Cannot be changed after creation.'}
          >
            <Input
              inputSize="sm"
              className="font-mono"
              value={c.username}
              onChange={(e) => c.setUsername(e.target.value)}
              disabled={c.mode !== 'create'}
              placeholder="e.g. app_user"
            />
          </FormField>
          <FormField
            label="Authentication database"
            description="Identity is <authDb>.<username>. Use admin for cluster-wide users, or $external for x.509 / LDAP / Kerberos."
          >
            <Input
              inputSize="sm"
              className="font-mono"
              value={c.authDb}
              onChange={(e) => c.setAuthDb(e.target.value)}
              disabled={c.mode !== 'create'}
              placeholder="admin"
            />
          </FormField>
        </FormSection>

        {!isExternal && c.mode === 'create' && (
          <FormSection title="Password" icon={MdLock}>
            <PasswordField c={c} label="Password" placeholder="••••••••" />
            {c.hasSpecialChars && (
              <AlertBox variant="warning">
                This password contains characters (: / ? # [ ] @) that must be percent-encoded in a
                connection string.
              </AlertBox>
            )}
          </FormSection>
        )}

        {!isExternal && c.mode === 'password' && (
          <FormSection title="Password" icon={MdLock}>
            <PasswordField c={c} label="New password" placeholder="Enter a new password" />
          </FormSection>
        )}

        {!isExternal && c.mode === 'edit' && (
          <FormSection title="Password" icon={MdLock}>
            <PasswordField c={c} label="New password" placeholder="Leave blank to keep current" />
          </FormSection>
        )}

        {c.wantsRoles && (
          <FormSection title="Roles" icon={MdShield}>
            {c.rolesError ? (
              <AlertBox variant="warning">Couldn't load roles for this connection.</AlertBox>
            ) : (
              <RolePicker
                availableRoles={c.availableRoles}
                value={c.roles}
                onChange={c.setRoles}
                disabled={c.rolesLoading}
              />
            )}
            {c.mode === 'edit' &&
              (c.roleDiff.added.length > 0 || c.roleDiff.removed.length > 0) && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {c.roleDiff.added.map((r) => (
                    <Badge key={`a-${r.role}-${r.db}`} variant="success" size="xs" mono>
                      +{r.role}@{r.db}
                    </Badge>
                  ))}
                  {c.roleDiff.removed.map((r) => (
                    <Badge key={`r-${r.role}-${r.db}`} variant="error" size="xs" mono>
                      −{r.role}@{r.db}
                    </Badge>
                  ))}
                </div>
              )}
          </FormSection>
        )}

        {c.isAtlas && c.mode !== 'password' && (
          <FormSection title="Atlas options" icon={MdCloudQueue}>
            <FormField
              label="Description"
              description="Optional. Shown in Atlas; max 100 characters."
            >
              <Input
                inputSize="sm"
                value={c.description}
                onChange={(e) => c.setDescription(e.target.value)}
                placeholder="e.g. CI service account"
              />
            </FormField>
            <FormField
              label="Temporary user — delete after"
              description="Optional. Must be within 7 days. Atlas deletes the user automatically."
            >
              <Input
                inputSize="sm"
                type="date"
                value={c.deleteAfterDate}
                onChange={(e) => c.setDeleteAfterDate(e.target.value)}
              />
            </FormField>

            {/* Scopes. The description states the default rather than offering an "all" row,
                because in Atlas the ABSENCE of scopes IS "every cluster in the project" — a row
                saying so would be a second way to express nothing. There is no cluster list to
                pick from (nothing enumerates a project's clusters yet), so the name is free text
                with this connection's own cluster as the placeholder, which is the case that
                actually comes up. */}
            <FormField
              label="Scopes"
              description="Optional. Restrict this user to specific clusters or data lakes. Leave empty for every cluster in the project."
            >
              <div className="space-y-1.5">
                {c.scopes.map((scope, index) => (
                  <div key={index} className="flex items-center gap-1.5">
                    <Select
                      selectSize="sm"
                      value={scope.type}
                      onChange={(type) =>
                        c.setScope(index, { ...scope, type: type as AtlasUserScope['type'] })
                      }
                      options={[
                        { value: 'CLUSTER', label: 'Cluster' },
                        { value: 'DATA_LAKE', label: 'Data lake' },
                        { value: 'STREAM', label: 'Stream' }
                      ]}
                      aria-label={`Scope ${index + 1} type`}
                    />
                    <Input
                      inputSize="sm"
                      className="font-mono flex-1"
                      value={scope.name}
                      onChange={(e) => c.setScope(index, { ...scope, name: e.target.value })}
                      placeholder={c.atlasClusterName ?? 'Cluster0'}
                      aria-label={`Scope ${index + 1} name`}
                    />
                    {/* `sm`, the height of the `sm` select and field beside it. */}
                    <Button
                      type="button"
                      variant="dangerGhost"
                      size="sm"
                      onClick={() => c.removeScope(index)}
                      aria-label={`Remove scope ${index + 1}`}
                      title={`Remove scope ${index + 1}`}
                    >
                      <MdDeleteOutline size={15} aria-hidden="true" />
                    </Button>
                  </div>
                ))}
                <Button variant="secondary" size="sm" onClick={c.addScope}>
                  <MdAdd size={14} />
                  Add scope
                </Button>
              </div>
            </FormField>
          </FormSection>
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
          {SUBMIT_LABEL[c.mode]}
        </Button>
      </ModalFooter>
    </Modal>
  );
});
