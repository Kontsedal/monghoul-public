import { POSTGRESQL_FORM } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdSecurity } from 'react-icons/md';
import { HostKeyField } from '../connectionModal.hostKeyField';
import { SecretInput } from '../connectionModal.secretInput';
import { TlsWeakerNote } from '../connectionModal.tlsWeakerNote';
import { sqlFormTexts } from '../sql/sqlFormTexts';

/** Security: the TLS mode with its CA file, and the SSH tunnel. */
export const PostgresqlSecurityTab = memo(function PostgresqlSecurityTab({
  model
}: {
  model: PostgresqlFormModel;
}) {
  const { draft, errors } = model;
  const engine = model.engine ?? POSTGRESQL_FORM;
  const texts = sqlFormTexts(model.engine);
  const mode = texts.tlsModes.find((entry) => entry.value === draft.tlsMode);
  return (
    <div className="space-y-4">
      <FormSection title="TLS" icon={MdSecurity}>
        <FormField label="TLS mode" description={mode?.description}>
          <Select
            value={draft.tlsMode}
            onChange={(value) => model.update({ tlsMode: value })}
            options={texts.tlsModes.map(({ value, label }) => ({ value, label }))}
            data-testid="connection-tls-mode"
          />
        </FormField>
        <TlsWeakerNote text={model.tlsWeaker} testId="connection-tls-weaker" />
        {/* Shown for the engine's CA mode, and while a path is set so its error and its removal
            stay in reach after a mode change. */}
        {(draft.tlsMode === engine.caMode || draft.caPath !== '') && (
          <FormField
            label="CA certificate file"
            description={texts.caDescription}
            error={errors.caPath}
          >
            <FileLocationPicker
              value={draft.caPath}
              onChange={(caPath) => model.update({ caPath })}
              onBrowse={model.browseCaFile}
              mode="file"
              placeholder="/path/to/ca.crt"
              error={errors.caPath}
            />
          </FormField>
        )}
      </FormSection>

      <FormSection title="SSH Tunnel" icon={MdSecurity}>
        <Checkbox
          checked={draft.sshEnabled}
          onChange={(sshEnabled) => model.update({ sshEnabled })}
          label="Enable SSH tunnel"
          description={texts.sshDescription}
          data-testid="connection-ssh-enabled"
        />
        {draft.sshEnabled && (
          <>
            <FormGrid cols={2}>
              <FormField label="SSH Server Host" required error={errors.sshHost}>
                <Input
                  value={draft.sshHost}
                  onChange={(e) => model.update({ sshHost: e.target.value })}
                  placeholder="ssh.example.com"
                  invalid={!!errors.sshHost}
                  data-testid="connection-ssh-host-input"
                />
              </FormField>
              <FormField label="SSH Server Port" error={errors.sshPort}>
                <Input
                  value={draft.sshPort}
                  inputMode="numeric"
                  onChange={(e) => model.update({ sshPort: e.target.value })}
                  placeholder="22"
                  invalid={!!errors.sshPort}
                />
              </FormField>
            </FormGrid>
            <FormField label="SSH Username" required error={errors.sshUsername}>
              <Input
                value={draft.sshUsername}
                onChange={(e) => model.update({ sshUsername: e.target.value })}
                placeholder="ssh_user"
                invalid={!!errors.sshUsername}
              />
            </FormField>
            <FormField label="SSH Authentication Method">
              <Select
                value={draft.sshAuthMethod}
                onChange={(value) =>
                  model.update({ sshAuthMethod: value as 'password' | 'privateKey' })
                }
                options={[
                  { value: 'password', label: 'Password Authentication' },
                  { value: 'privateKey', label: 'Private Key Authentication' }
                ]}
              />
            </FormField>
            {draft.sshAuthMethod === 'password' ? (
              <FormField label="SSH Password">
                <SecretInput
                  state={model.secrets.sshPassword}
                  value={draft.sshPassword}
                  onChange={(sshPassword) => model.update({ sshPassword })}
                  onClear={() => model.clearSecret('sshPassword')}
                  onUndo={() => model.undoClearSecret('sshPassword')}
                  label="SSH Password"
                  placeholder="SSH password"
                  revealable
                />
              </FormField>
            ) : (
              <FormField label="SSH Private Key File" required error={errors.sshPrivateKeyPath}>
                <FileLocationPicker
                  value={draft.sshPrivateKeyPath}
                  onChange={(sshPrivateKeyPath) => model.update({ sshPrivateKeyPath })}
                  onBrowse={model.browseSshKey}
                  mode="file"
                  placeholder="~/.ssh/id_ed25519"
                  error={errors.sshPrivateKeyPath}
                />
              </FormField>
            )}
            {model.mode === 'edit' && <HostKeyField model={model} />}
          </>
        )}
      </FormSection>
    </div>
  );
});
