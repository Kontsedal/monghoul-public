import type { AtlasApiKeysController as Controller } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdCloudQueue, MdKey } from 'react-icons/md';

/** The two kinds, named the way Atlas names them on the screens they come from. */
const AUTH_TYPE_OPTIONS = [
  { value: 'api-key', label: 'API key (public / private)' },
  { value: 'service-account', label: 'Service account (client ID / secret)' }
];

/** Warn inside this many days of a service-account secret expiring. */
const EXPIRY_WARNING_DAYS = 30;

export const AtlasApiKeysView = memo(function AtlasApiKeysView({ c }: { c: Controller }) {
  const isServiceAccount = c.authType === 'service-account';
  const expiresInDays = c.secretExpiresInDays;
  const expirySoon = expiresInDays !== null && expiresInDays <= EXPIRY_WARNING_DAYS;
  return (
    /* `md`, not `lg`, as for Create User and Create Role: a form does not become a workspace by
       having a lot of fields. Two `FormSection`s of one column of `sm` inputs is a form. The
       widest value this dialog holds is a 24-character project id, and its longest line is
       `AlertBox` prose, which reads better at the narrower width. */
    <Modal dismissable={!c.isPending} title="Connect Atlas Credentials" size="md">
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: c.connectionName ?? 'Connection' },
            { label: 'Atlas', highlight: true }
          ]}
        />

        {isServiceAccount ? (
          <AlertBox variant="info" title="Create a service account">
            In the Atlas dashboard: Access Manager → Project → Applications → Service Accounts →
            Create. Grant it the <strong>Project Database Access Admin</strong> role, and add your
            current IP to its access list (otherwise Atlas rejects requests with 403). Copy the
            client secret when it is shown — Atlas will not show it again. The secret{' '}
            <strong>expires</strong>, on the interval you choose when creating it.
          </AlertBox>
        ) : (
          <AlertBox variant="info" title="Create a Project API key">
            In the Atlas dashboard: Security → Project Identity &amp; Access → Create Application →
            API Key. Grant it the <strong>Project Database Access Admin</strong> role, and add your
            current IP to the key’s API access list (otherwise Atlas rejects requests with 403).
            Keys are stored encrypted on this device and are used only to call the Atlas
            Administration API.
          </AlertBox>
        )}

        {c.configured && (
          <AlertBox variant="success" title="Currently connected">
            {c.existingAuthType === 'service-account' ? 'Service account' : 'API key'}
            {c.existingClusterName ? ` · cluster ${c.existingClusterName}` : ''}
            {c.existingProjectId ? ` · project ${c.existingProjectId}` : ''}. Enter new credentials
            to replace them, or disconnect below.
          </AlertBox>
        )}

        {/* Only a service account can expire, and only once Atlas has told us when. A key pair has
            no equivalent — it works until someone revokes it. */}
        {c.configured && expiresInDays !== null && (
          <AlertBox
            variant={expirySoon ? 'warning' : 'info'}
            title={expiresInDays < 0 ? 'The client secret has expired' : 'Client secret expiry'}
          >
            {expiresInDays < 0
              ? `It expired ${Math.abs(expiresInDays)} day${Math.abs(expiresInDays) === 1 ? '' : 's'} ago, so user management will fail until you create a new secret in Atlas and paste it below.`
              : `Expires in ${expiresInDays} day${expiresInDays === 1 ? '' : 's'} (${c.existingSecretExpiresAt}). Create a new secret in Atlas before then and paste it below — there is no renewal.`}
          </AlertBox>
        )}

        <FormSection title="Credentials" icon={MdKey}>
          <FormField
            label="Credential type"
            description="Atlas is moving from API keys to service accounts. Both work; a service account authenticates with OAuth2 and its secret expires."
          >
            <Select
              selectSize="sm"
              value={c.authType}
              onChange={(value) => c.setAuthType(value as Controller['authType'])}
              options={AUTH_TYPE_OPTIONS}
              aria-label="Credential type"
              data-testid="atlas-auth-type"
            />
          </FormField>

          {/* Two field pairs behind one selector rather than one relabelled pair: switching type
              must not turn a half-typed client ID into a public key. */}
          <FormField label={isServiceAccount ? 'Client ID' : 'Public key'}>
            <Input
              inputSize="sm"
              className="font-mono"
              value={isServiceAccount ? c.clientId : c.publicKey}
              onChange={(e) =>
                isServiceAccount ? c.setClientId(e.target.value) : c.setPublicKey(e.target.value)
              }
              placeholder={isServiceAccount ? 'mdb_sa_id_…' : 'e.g. abcdefgh'}
              data-testid="atlas-credential-id"
            />
          </FormField>
          <FormField label={isServiceAccount ? 'Client secret' : 'Private key'}>
            <div className="flex items-center gap-2">
              <Input
                inputSize="sm"
                type={c.revealPrivate ? 'text' : 'password'}
                className="font-mono"
                value={isServiceAccount ? c.clientSecret : c.privateKey}
                onChange={(e) =>
                  isServiceAccount
                    ? c.setClientSecret(e.target.value)
                    : c.setPrivateKey(e.target.value)
                }
                placeholder={
                  isServiceAccount ? 'mdb_sa_sk_…' : '••••••••-••••-••••-••••-••••••••••••'
                }
                data-testid="atlas-credential-secret"
              />
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => c.setRevealPrivate(!c.revealPrivate)}
              >
                {c.revealPrivate ? 'Hide' : 'Show'}
              </Button>
            </div>
          </FormField>
        </FormSection>

        <FormSection title="Project" icon={MdCloudQueue}>
          <FormField
            label="Project ID"
            description="The 24-character Project ID from the Atlas URL. Leave blank to auto-detect it from this cluster's hostname."
          >
            <div className="flex items-center gap-2">
              <Input
                inputSize="sm"
                className="font-mono"
                value={c.projectId}
                onChange={(e) => c.setProjectId(e.target.value)}
                placeholder="auto-detect"
              />
              <Button
                size="sm"
                variant="secondary"
                type="button"
                onClick={c.autoDetect}
                disabled={!c.canSubmit || c.isPending}
              >
                Auto-detect
              </Button>
            </div>
          </FormField>
          {c.detected && (
            <div className="text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
              Detected: {c.detected.projectName ?? c.detected.projectId}
              {c.detected.clusterName ? ` · ${c.detected.clusterName}` : ''}
            </div>
          )}
        </FormSection>
      </ModalContent>

      <ModalFooter onCancel={() => c.closeModal(c.modalId)} loading={c.isPending}>
        {c.configured && (
          <Button size="sm" variant="secondary" onClick={c.disconnect} disabled={c.isPending}>
            Disconnect
          </Button>
        )}
        <Button
          variant="primary"
          size="sm"
          onClick={c.submit}
          disabled={!c.canSubmit || c.isPending}
        >
          Connect
        </Button>
      </ModalFooter>
    </Modal>
  );
});
