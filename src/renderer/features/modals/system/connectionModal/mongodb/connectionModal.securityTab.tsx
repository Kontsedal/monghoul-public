import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdSecurity } from 'react-icons/md';
import { SecretInput } from '../connectionModal.secretInput';

type Controller = ConnectionModalController;

const tertiary = { color: 'var(--color-foreground-tertiary)' };

/**
 * The saved profile's SSH host key, with Forget. A key is recorded only
 * when the user trusts it at a Connect or a Test.
 */
function HostKeyField({ ctrl }: { ctrl: Controller }) {
  const key = ctrl.recordedHostKey;
  return (
    <FormField label="Host key">
      {key ? (
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs"
            title={`${key.keyType} ${key.sha256}`}
          >
            {key.keyType} {key.sha256}
          </span>
          <Button size="sm" variant="secondary" onClick={ctrl.forgetHostKey}>
            Forget
          </Button>
        </div>
      ) : (
        <span className="text-xs" style={tertiary}>
          No host key recorded. The next connection asks you to trust it.
        </span>
      )}
    </FormField>
  );
}

/**
 * The Security tab: the SSH tunnel and the SSL/TLS certificates.
 */
export const SecurityTab = memo(function SecurityTab({ ctrl }: { ctrl: Controller }) {
  return (
    <div className="space-y-4">
      <FormSection title="SSH Tunnel Configuration" icon={MdSecurity}>
        <Checkbox
          checked={ctrl.sshEnabled}
          onChange={(checked) => {
            ctrl.setSshEnabled(checked);
            ctrl.setTestStatus('idle');
          }}
          label="Enable SSH tunnel"
          description="Reach MongoDB through an SSH server, for a database that is not exposed directly."
        />
        {ctrl.sshEnabled && (
          <>
            <FormGrid cols={2}>
              <FormField label="SSH Server Host" required description="SSH server hostname or IP">
                <Input
                  value={ctrl.sshHost}
                  onChange={(e) => {
                    ctrl.setSshHost(e.target.value);
                    ctrl.setTestStatus('idle');
                  }}
                  placeholder="ssh.example.com"
                />
              </FormField>
              <FormField label="SSH Server Port" description="Default SSH port is 22">
                <Input
                  type="number"
                  value={ctrl.sshPort}
                  onChange={(e) => ctrl.setSshPort(Number(e.target.value))}
                  placeholder="22"
                />
              </FormField>
            </FormGrid>
            <FormField label="SSH Username" required>
              <Input
                value={ctrl.sshUsername}
                onChange={(e) => ctrl.setSshUsername(e.target.value)}
                placeholder="ssh_user"
              />
            </FormField>
            <FormField
              label="SSH Authentication Method"
              description="Choose how to authenticate with the SSH server"
            >
              <Select
                value={ctrl.sshAuthMethod}
                onChange={(value) => ctrl.setSshAuthMethod(value as 'password' | 'privateKey')}
                options={[
                  { value: 'password', label: 'Password Authentication' },
                  { value: 'privateKey', label: 'Private Key Authentication' }
                ]}
              />
            </FormField>
            {ctrl.sshAuthMethod === 'password' ? (
              <FormField label="SSH Password" required>
                <SecretInput
                  state={ctrl.secrets.sshPassword}
                  value={ctrl.sshPassword}
                  onChange={ctrl.setSshPassword}
                  onClear={() => ctrl.clearSecret('sshPassword')}
                  label="SSH Password"
                  onUndo={() => ctrl.undoClearSecret('sshPassword')}
                  placeholder="••••••••"
                />
              </FormField>
            ) : (
              <FormField
                label="SSH Private Key File"
                required
                description="Path to your SSH private key"
              >
                <FileLocationPicker
                  value={ctrl.sshPrivateKeyPath}
                  onChange={ctrl.setSshPrivateKeyPath}
                  onBrowse={ctrl.browseSSHPrivateKey}
                  mode="file"
                  placeholder="~/.ssh/id_rsa"
                />
              </FormField>
            )}
            {ctrl.mode === 'edit' && <HostKeyField ctrl={ctrl} />}
          </>
        )}
      </FormSection>

      <FormSection title="SSL/TLS Configuration" icon={MdSecurity}>
        <Checkbox
          checked={ctrl.sslEnabled}
          onChange={(checked) => {
            ctrl.setSslEnabled(checked);
            ctrl.setTestStatus('idle');
          }}
          label="Enable SSL/TLS encryption"
        />
        {ctrl.sslEnabled && (
          <>
            {/* Nothing here needs the user's attention, so no warning colour. The one state on this
            tab that DOES warrant it is below. */}
            <div className="mt-3">
              <Checkbox
                checked={ctrl.allowInvalidCertificates}
                onChange={ctrl.setAllowInvalidCertificates}
                label="Allow invalid SSL certificates"
                description="Accepts self-signed and expired certificates. Do not use against production."
              />
            </div>
            <FormField
              label="CA Certificate File"
              description="Optional: Path to Certificate Authority certificate file"
            >
              <FileLocationPicker
                value={ctrl.caCertificatePath}
                onChange={ctrl.setCaCertificatePath}
                onBrowse={ctrl.browseCACertificate}
                mode="file"
                placeholder="/path/to/ca.pem"
              />
            </FormField>
          </>
        )}
      </FormSection>
    </div>
  );
});
