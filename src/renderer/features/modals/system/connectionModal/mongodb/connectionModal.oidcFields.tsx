import type { OidcFieldsModel } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { FormField } from '@renderer/primitives/layout/formSection';
import { OIDC_DEFAULT_REDIRECT_URI } from '@shared/oidcSignIn';
import { memo } from 'react';

/** The username hint: Individual Fields only, because a connection string carries its own. */
interface UsernameHint {
  value: string;
  onChange: (value: string) => void;
}

/**
 * The OIDC block, in the style of the Kerberos and AWS blocks: what happens, the username hint,
 * the Redirect URI, and the two checkboxes. No password, no "Save password" and no
 * authentication database: the person signs in through the browser and the source is fixed.
 *
 * URI mode renders it under an OIDC connection string, without the username.
 */
export const OidcFields = memo(function OidcFields({
  oidc,
  username
}: {
  oidc: OidcFieldsModel;
  username?: UsernameHint;
}) {
  return (
    <>
      <p className="text-xs text-foreground-secondary" data-testid="connection-oidc-intro">
        Monghoul opens your identity provider's page in the browser when it connects. It stores no
        password.
      </p>
      {username && (
        <FormField
          label="Username"
          description="Optional. The server may need it to pick your identity provider, and the provider gets it as a hint."
        >
          <Input
            value={username.value}
            onChange={(e) => username.onChange(e.target.value)}
            placeholder="you@example.com"
            data-testid="connection-oidc-username"
          />
        </FormField>
      )}
      <FormField
        label="Redirect URI"
        error={oidc.redirectUriProblem ?? undefined}
        description="It must match the redirect address registered at your identity provider."
      >
        <Input
          value={oidc.redirectUri}
          onChange={(e) => oidc.setRedirectUri(e.target.value)}
          placeholder={OIDC_DEFAULT_REDIRECT_URI}
          invalid={oidc.redirectUriProblem !== null}
          className="font-mono"
          data-testid="connection-oidc-redirect-uri"
        />
      </FormField>
      <div>
        <Checkbox
          size="sm"
          checked={oidc.trustServer}
          onChange={oidc.setTrustServer}
          label="Trust this server with my sign-in"
          description="Monghoul sends your sign-in only to MongoDB Atlas and to this computer, unless you trust the server. Turn this on for a server of your own."
          data-testid="connection-oidc-trust-server"
        />
        {oidc.serverNeedsTrust && (
          <p className="mt-1 ml-6 text-xs text-warning" data-testid="connection-oidc-trust-needed">
            This server is not MongoDB Atlas or this computer, so it needs this setting to get your
            sign-in.
          </p>
        )}
      </div>
      <Checkbox
        size="sm"
        checked={oidc.staySignedIn}
        onChange={oidc.setStaySignedIn}
        label="Stay signed in"
        description="Monghoul keeps the sign-in between app starts, encrypted like a saved password. When off, it asks you to sign in again after each start."
        data-testid="connection-oidc-stay-signed-in"
      />
    </>
  );
});
