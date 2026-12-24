import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker';
import { Input } from '@renderer/primitives/form/input';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { Textarea } from '@renderer/primitives/form/textarea';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import type { KerberosCanonicalizationInput } from '@shared/connectionTypes';
import { OIDC_AUTH_LABEL } from '@shared/oidcSignIn';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { AuthMethod } from '@shared/types';
import { memo } from 'react';
import { MdStorage, MdVpnKey } from 'react-icons/md';
import { SecretInput, UriPasswordLine } from '../connectionModal.secretInput';
import { OidcFields } from './connectionModal.oidcFields';

type Controller = ConnectionModalController;

/** The General tab: URI-or-form mode, the server list, and the authentication methods. */
export const GeneralTab = memo(function GeneralTab({ ctrl }: { ctrl: Controller }) {
  return (
    <div className="space-y-4">
      {/*
        Compact mode toggle. The row WRAPS, for the same reason `ModalFooter` does: "Method" plus a
        two-segment group is wider than a 280px dialog's 248px of content. The group carries
        `shrink-0`, so without a wrap it would sit clipped behind its own `overflow-hidden`, which
        `layout:check` does not report because a clip with no ellipsis is not a `clipped` finding.
      */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span
          className="text-xs font-medium shrink-0"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Method
        </span>
        <SegmentedGroup
          options={[
            { key: 'uri', label: 'Connection String' },
            { key: 'form', label: 'Individual Fields' }
          ]}
          value={ctrl.connectionMode}
          /*
           * The two sides do different work, so this branches rather than passing a setter.
           * Switching to a URI drops any credential the URI cannot describe, so the controller
           * asks first instead of doing it silently; switching to the form parses the URI that
           * is already typed. It is a function of the key, so `SegmentedGroup` needs no
           * per-option handler.
           */
          onChange={(mode) => {
            if (mode === 'uri') {
              ctrl.switchToUriMode();
              return;
            }
            ctrl.setConnectionMode('form');
            ctrl.setTestStatus('idle');
            if (ctrl.uri.trim()) ctrl.applyParsedUri(ctrl.uri);
          }}
          size="sm"
          ariaLabel="Connection method"
          testIdPrefix="connection-mode"
        />
      </div>

      {ctrl.connectionMode === 'uri' && <UriFields ctrl={ctrl} />}

      {ctrl.connectionMode === 'form' && (
        <>
          <ServerSection ctrl={ctrl} />
          <AuthenticationSection ctrl={ctrl} />
        </>
      )}
    </div>
  );
});

/** URI mode: the string, and the settings a string cannot carry. */
function UriFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      <FormField
        label="MongoDB Connection URI"
        required
        error={ctrl.errors.uri ?? ctrl.uriProblem ?? undefined}
        description="Supports mongodb:// and mongodb+srv:// protocols"
      >
        <Textarea
          value={ctrl.uri}
          onChange={(e) => {
            ctrl.setUri(e.target.value);
            ctrl.setTestStatus('idle');
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text');
            if (pasted.startsWith('mongodb://') || pasted.startsWith('mongodb+srv://')) {
              // Defer so the textarea value updates first
              setTimeout(() => ctrl.applyParsedUri(pasted), 0);
            }
          }}
          placeholder="mongodb://username:password@host:port/database?authSource=admin"
          data-testid="connection-uri-input"
          // The value is a URI, so it reads in a mono face; everything else about the box
          // — surface, border, focus ring, padding — is the primitive's `md`. `invalid`
          // rather than `error` because the `FormField` above already prints the message:
          // this asks for the red border only, which the field keeps through focus. A
          // primary ring over an error border would read as the error having cleared.
          className="font-mono"
          invalid={!!ctrl.errors.uri || ctrl.uriProblem !== null}
          rows={3}
        />
      </FormField>

      {/* An OIDC string keeps the three settings a string cannot carry. */}
      {ctrl.uriUsesOidc && (
        <FormSection title="OIDC Sign-in" icon={MdVpnKey}>
          <OidcFields oidc={ctrl.oidc} />
        </FormSection>
      )}

      {/*
        The same control form mode carries, and the only gesture URI mode has for "forget this
        password". Deleting `:password` from the string does not remove the stored one: the
        repository preserves an absent password in URI mode on purpose, because that mode never
        round-trips it and without the rule a rename destroyed the credential. Unticking this
        strips the string AND sends `savePassword: false`, which is the repository's one
        unambiguous delete.

        Shown only when there IS one to withhold — inline in the URI, or stripped out and stored
        on a previous save. Under the field rather than beside it, because the field is a
        three-row textarea.
      */}
      <UriPasswordLine
        state={ctrl.secrets.password}
        typedInString={stripUriPassword(ctrl.uri).password !== undefined}
        onClear={() => ctrl.clearSecret('password')}
        onUndo={() => ctrl.undoClearSecret('password')}
      />
      {ctrl.uriHasPassword && (
        <Checkbox
          size="sm"
          checked={ctrl.savePassword}
          onChange={ctrl.setSavePassword}
          label="Save password"
          description="When off, the password is removed from the connection string and never written to disk. A password you type now is kept until you quit, and Monghoul asks for one whenever it has none."
          data-testid="connection-save-password"
        />
      )}
    </>
  );
}

/** Form mode's hosts: an SRV name, or a host and a port. */
function ServerSection({ ctrl }: { ctrl: Controller }) {
  return (
    <FormSection title="Server Configuration" icon={MdStorage}>
      <Checkbox
        checked={ctrl.srvMode}
        onChange={ctrl.setSrvMode}
        label="SRV record (mongodb+srv://)"
        description="For Atlas, and anywhere else the hosts come from a DNS lookup."
      />
      <FormGrid cols={ctrl.srvMode ? 1 : 2}>
        <FormField
          label={ctrl.srvMode ? 'SRV Hostname' : 'Host Address'}
          required
          error={ctrl.errors.host}
          description={
            ctrl.srvMode
              ? 'DNS seed hostname (e.g. cluster0.abc123.mongodb.net)'
              : 'MongoDB server hostname or IP address'
          }
        >
          <Input
            value={ctrl.host}
            onChange={(e) => {
              ctrl.setHost(e.target.value);
              ctrl.setTestStatus('idle');
            }}
            placeholder={
              ctrl.srvMode ? 'cluster0.abc123.mongodb.net' : 'localhost or 192.168.1.100'
            }
            invalid={!!ctrl.errors.host}
            data-testid="connection-host-input"
          />
        </FormField>
        {!ctrl.srvMode && (
          <FormField label="Port Number" description="Default MongoDB port is 27017">
            <Input
              type="number"
              min={1}
              max={65535}
              value={ctrl.port}
              onChange={(e) => {
                ctrl.setPort(Number(e.target.value));
                ctrl.setTestStatus('idle');
              }}
              placeholder="27017"
              data-testid="connection-port-input"
            />
          </FormField>
        )}
      </FormGrid>
      <FormField label="Default Database" description="Optional: Database to connect to by default">
        <Input
          value={ctrl.defaultDatabase}
          onChange={(e) => ctrl.setDefaultDatabase(e.target.value)}
          placeholder="myDatabase"
          data-testid="connection-database-input"
        />
      </FormField>
    </FormSection>
  );
}

/**
 * The authentication method and its fields. The methods share nothing but this section, so each has
 * its own component.
 */
function AuthenticationSection({ ctrl }: { ctrl: Controller }) {
  return (
    <FormSection title="Authentication" icon={MdVpnKey}>
      <FormField
        label="Authentication Method"
        description="Select the authentication mechanism for this connection"
      >
        <Select
          value={ctrl.authMethod}
          onChange={(value) => ctrl.setAuthMethod(value as AuthMethod)}
          data-testid="connection-auth-method"
          options={[
            { value: 'none', label: 'No Authentication' },
            { value: 'username-password', label: 'Username / Password' },
            { value: 'scram-sha-1', label: 'SCRAM-SHA-1' },
            { value: 'scram-sha-256', label: 'SCRAM-SHA-256' },
            { value: 'x509', label: 'X.509 Certificate' },
            { value: 'ldap', label: 'LDAP' },
            { value: 'kerberos', label: 'Kerberos' },
            { value: 'aws-iam', label: 'AWS IAM' },
            { value: 'oidc', label: OIDC_AUTH_LABEL }
          ]}
        />
      </FormField>

      {(ctrl.authMethod === 'username-password' ||
        ctrl.authMethod === 'scram-sha-1' ||
        ctrl.authMethod === 'scram-sha-256') && <PasswordAuthFields ctrl={ctrl} />}

      {ctrl.authMethod === 'x509' && <X509AuthFields ctrl={ctrl} />}
      {ctrl.authMethod === 'ldap' && <LdapAuthFields ctrl={ctrl} />}
      {ctrl.authMethod === 'kerberos' && <KerberosAuthFields ctrl={ctrl} />}
      {ctrl.authMethod === 'aws-iam' && <AwsAuthFields ctrl={ctrl} />}

      {/* OIDC: the person signs in through the browser (`connectionModal.oidcFields.tsx`) */}
      {ctrl.authMethod === 'oidc' && (
        <OidcFields
          oidc={ctrl.oidc}
          username={{ value: ctrl.username, onChange: ctrl.setUsername }}
        />
      )}
    </FormSection>
  );
}

/** Username / Password, SCRAM-SHA-1 and SCRAM-SHA-256. */
function PasswordAuthFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      <FormGrid cols={2}>
        <FormField label="Username" required>
          <Input
            value={ctrl.username}
            onChange={(e) => {
              ctrl.setUsername(e.target.value);
              ctrl.setTestStatus('idle');
            }}
            placeholder="mongodb_user"
            data-testid="connection-username-input"
          />
        </FormField>
        <FormField label="Password" required>
          <SecretInput
            state={ctrl.secrets.password}
            value={ctrl.password}
            onChange={(value) => {
              ctrl.setPassword(value);
              ctrl.setTestStatus('idle');
            }}
            onClear={() => ctrl.clearSecret('password')}
            onUndo={() => ctrl.undoClearSecret('password')}
            placeholder="••••••••"
            label="Password"
            testId="connection-password-input"
          />
        </FormField>
      </FormGrid>
      <FormField
        label="Authentication Database"
        description="Database where user credentials are stored"
      >
        <Input
          value={ctrl.authSource}
          onChange={(e) => ctrl.setAuthSource(e.target.value)}
          placeholder="admin"
        />
      </FormField>
      {/* Only offered where there IS a password to save: x.509, Kerberos and
      LDAP-with-a-cert have no credential this setting could withhold. */}
      <Checkbox
        size="sm"
        checked={ctrl.savePassword}
        onChange={ctrl.setSavePassword}
        label="Save password"
        description="When off, the password is never written to disk. A password you type now is kept until you quit, and Monghoul asks for one whenever it has none."
        data-testid="connection-save-password"
      />
    </>
  );
}

function X509AuthFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      <FormField
        label="Client Certificate File"
        required
        description="Path to your X.509 client certificate"
      >
        <FileLocationPicker
          value={ctrl.x509CertificatePath}
          onChange={ctrl.setX509CertificatePath}
          onBrowse={ctrl.browseX509Certificate}
          mode="file"
          placeholder="/path/to/client.pem"
        />
      </FormField>
      <FormField
        label="Certificate Passphrase"
        description="Optional: Required if your certificate is encrypted"
      >
        <SecretInput
          state={ctrl.secrets.x509CertificatePassphrase}
          value={ctrl.x509Passphrase}
          onChange={ctrl.setX509Passphrase}
          onClear={() => ctrl.clearSecret('x509CertificatePassphrase')}
          label="Certificate Passphrase"
          onUndo={() => ctrl.undoClearSecret('x509CertificatePassphrase')}
          placeholder="Enter passphrase if required"
        />
      </FormField>
    </>
  );
}

function LdapAuthFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      <FormField
        label="LDAP Username"
        required
        description="Your LDAP username (typically in email format)"
      >
        <Input
          value={ctrl.ldapUsername}
          onChange={(e) => ctrl.setLDAPUsername(e.target.value)}
          placeholder="user@example.com"
        />
      </FormField>
      <FormField label="LDAP Password" required>
        <SecretInput
          state={ctrl.secrets.password}
          value={ctrl.password}
          onChange={ctrl.setPassword}
          label="LDAP Password"
          onClear={() => ctrl.clearSecret('password')}
          onUndo={() => ctrl.undoClearSecret('password')}
          placeholder="••••••••"
        />
      </FormField>
    </>
  );
}

function KerberosAuthFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      <FormField
        label="Kerberos Principal"
        description="Your Kerberos principal (e.g., user@REALM)"
        required
      >
        <Input
          value={ctrl.username}
          onChange={(e) => ctrl.setUsername(e.target.value)}
          placeholder="user@EXAMPLE.COM"
        />
      </FormField>
      <FormField
        label="Kerberos Service Name"
        description="Service principal name (default: mongodb)"
      >
        <Input
          value={ctrl.kerberosServiceName}
          onChange={(e) => ctrl.setKerberosServiceName(e.target.value)}
          placeholder="mongodb"
        />
      </FormField>
      {/*
       * Host canonicalization has its own control, so filling in a credential-cache path
       * does
       * not turn it on.
       *
       * "Default" is not a fourth behaviour. It is what a connection saved before the
       * control
       * existed carries, and it applies the rule those connections always had.
       */}
      <FormField
        label="Canonicalize Host Name"
        description="How the server's hostname is resolved before the service principal is built"
      >
        <Select
          value={ctrl.kerberosCanonicalizeHostName}
          onChange={(value) =>
            ctrl.setKerberosCanonicalizeHostName(value as KerberosCanonicalizationInput)
          }
          options={[
            { value: 'default', label: 'Default (on when a cache file is set)' },
            { value: 'off', label: 'Off — use the hostname as written' },
            { value: 'forward', label: 'Forward — follow the CNAME' },
            { value: 'forwardAndReverse', label: 'Forward and reverse' }
          ]}
        />
      </FormField>
      <FormField
        label="Credential Cache File"
        description="Stored for your reference. Kerberos reads the cache from KRB5CCNAME in the environment, and this path is not passed to it."
      >
        <FileLocationPicker
          value={ctrl.kerberosCredentialCache}
          onChange={ctrl.setKerberosCredentialCache}
          onBrowse={ctrl.browseKerberosCredentialCache}
          mode="file"
          placeholder="/tmp/krb5cc_1000"
        />
      </FormField>
    </>
  );
}

function AwsAuthFields({ ctrl }: { ctrl: Controller }) {
  return (
    <>
      {/*
       * Neither field is `required`, and the description says what empty
       * means. Leaving both blank asks the driver for the AWS credentials on this
       * machine — an instance role, SSO, or `~/.aws` — which is what MongoDB's own
       * tooling does and what AWS recommends over a long-lived key in app config.
       * `AWSIAMAuthStrategy.validate` still refuses ONE of the two on its own.
       */}
      <FormField
        label="AWS Access Key ID"
        description="Leave both key fields empty to use the AWS credentials on this machine"
      >
        <Input
          value={ctrl.awsAccessKeyId}
          onChange={(e) => ctrl.setAwsAccessKeyId(e.target.value)}
          placeholder="AKIAIOSFODNN7EXAMPLE"
        />
      </FormField>
      <FormField label="AWS Secret Access Key" description="Your AWS IAM secret access key">
        <SecretInput
          state={ctrl.secrets.awsSecretAccessKey}
          value={ctrl.awsSecretAccessKey}
          onChange={ctrl.setAwsSecretAccessKey}
          onClear={() => ctrl.clearSecret('awsSecretAccessKey')}
          label="AWS Secret Access Key"
          onUndo={() => ctrl.undoClearSecret('awsSecretAccessKey')}
          placeholder="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
        />
      </FormField>
      <FormField
        label="AWS Session Token"
        description="Optional: Required for temporary credentials (e.g., from STS)"
      >
        <SecretInput
          state={ctrl.secrets.awsSessionToken}
          value={ctrl.awsSessionToken}
          onChange={ctrl.setAwsSessionToken}
          onClear={() => ctrl.clearSecret('awsSessionToken')}
          label="AWS Session Token"
          onUndo={() => ctrl.undoClearSecret('awsSessionToken')}
          placeholder="Leave empty for permanent credentials"
        />
      </FormField>
    </>
  );
}
