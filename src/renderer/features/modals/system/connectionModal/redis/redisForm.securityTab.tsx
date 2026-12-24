import {
  isLoopbackHost,
  keptTlsText,
  PLAIN_TEXT_WARNING,
  PLAIN_TEXT_WARNING_SSH
} from '@renderer/features/modals/system/connectionModal/redis/redisForm.draft';
import type { RedisFormModel } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import type { RedisTlsMode } from '@shared/providers/redis/redisConfig';
import { memo } from 'react';
import { MdSecurity } from 'react-icons/md';
import { HostKeyField } from '../connectionModal.hostKeyField';
import { SecretInput } from '../connectionModal.secretInput';
import { TlsWeakerNote } from '../connectionModal.tlsWeakerNote';

const TLS_MODES: { value: RedisTlsMode; label: string; description: string }[] = [
  {
    value: 'disable',
    label: 'Off',
    description: 'Plain TCP. Use it on this computer or a network you trust.'
  },
  {
    value: 'verify-system',
    label: 'Verify with the system CAs',
    description: "TLS, checked against the computer's trusted certificate authorities."
  },
  {
    value: 'verify-ca',
    label: 'Verify with a CA file',
    description: 'TLS, checked against the CA file you choose, as a private CA needs.'
  }
];

const tertiary = { color: 'var(--color-foreground-tertiary)' };

/**
 * Security: the TLS mode with its CA file, a client certificate, the host name check, and the
 * SSH tunnel. A mode shows only the fields it uses; the draft keeps the
 * others, and one line says they are not saved.
 */
export const RedisSecurityTab = memo(function RedisSecurityTab({
  model
}: {
  model: RedisFormModel;
}) {
  const { draft, errors } = model;
  const mode = TLS_MODES.find((entry) => entry.value === draft.tlsMode);
  const tls = draft.tlsMode !== 'disable';
  return (
    <div className="space-y-4">
      <FormSection title="TLS" icon={MdSecurity}>
        <FormField label="TLS mode" description={mode?.description}>
          <Select
            value={draft.tlsMode}
            onChange={(value) => model.update({ tlsMode: value as RedisTlsMode })}
            options={TLS_MODES.map(({ value, label }) => ({ value, label }))}
            data-testid="connection-tls-mode"
          />
        </FormField>
        {!tls && !isLoopbackHost(draft.host) && (
          <p
            className="text-xs"
            style={{ color: 'var(--color-warning)' }}
            data-testid="connection-plain-warning"
          >
            {draft.sshEnabled ? PLAIN_TEXT_WARNING_SSH : PLAIN_TEXT_WARNING}
          </p>
        )}
        <TlsWeakerNote text={model.tlsWeaker} testId="connection-tls-weaker" />
        {keptTlsText(draft) && (
          <p className="text-xs" style={tertiary} data-testid="connection-tls-kept">
            {keptTlsText(draft)}
          </p>
        )}
        {draft.tlsMode === 'verify-ca' && (
          <FormField label="CA certificate file" required error={errors.caPath}>
            <FileLocationPicker
              value={draft.caPath}
              onChange={(caPath) => model.update({ caPath })}
              onBrowse={() => model.browseFile('caPath')}
              mode="file"
              placeholder="/path/to/ca.crt"
              error={errors.caPath}
            />
          </FormField>
        )}
        {tls && (
          <>
            <FormGrid cols={2}>
              <FormField
                label="Client certificate file"
                description="For a server that checks the client. Choose the key too."
                error={errors.clientCertPath}
              >
                <FileLocationPicker
                  value={draft.clientCertPath}
                  onChange={(clientCertPath) => model.update({ clientCertPath })}
                  onBrowse={() => model.browseFile('clientCertPath')}
                  mode="file"
                  placeholder="/path/to/client.crt"
                  error={errors.clientCertPath}
                />
              </FormField>
              <FormField label="Client key file" error={errors.clientKeyPath}>
                <FileLocationPicker
                  value={draft.clientKeyPath}
                  onChange={(clientKeyPath) => model.update({ clientKeyPath })}
                  onBrowse={() => model.browseFile('clientKeyPath')}
                  mode="file"
                  placeholder="/path/to/client.key"
                  error={errors.clientKeyPath}
                />
              </FormField>
            </FormGrid>
            {/* With the system CAs, any public certificate passes for any host. */}
            <Checkbox
              checked={draft.skipHostCheck}
              onChange={(skipHostCheck) => model.update({ skipHostCheck })}
              label="Skip the host name check"
              description={
                draft.tlsMode === 'verify-system'
                  ? 'The certificate chain is still checked. Only the host name is not. Any certificate that a public authority issued then passes, for any host. Do not use against production.'
                  : 'The certificate chain is still checked. Only the host name is not. Do not use against production.'
              }
              data-testid="connection-skip-host-check"
            />
          </>
        )}
      </FormSection>

      <FormSection title="SSH Tunnel" icon={MdSecurity}>
        <Checkbox
          checked={draft.sshEnabled}
          onChange={(sshEnabled) => model.update({ sshEnabled })}
          label="Enable SSH tunnel"
          description="Connect through an SSH server that can reach the Redis server."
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
                  onBrowse={() => model.browseFile('sshPrivateKeyPath')}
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
