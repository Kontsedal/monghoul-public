/**
 * The OIDC half of `useConnectionModalBridge`: the three settings, the live rules, and the sign-in
 * a running Test waits for. Its own hook so the main bridge does not grow past its file cap.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { useMemo } from 'react';

type Api = CtrlApi<typeof connectionModalController>;

type OidcPart = Pick<
  ConnectionModalController,
  'oidc' | 'uriUsesOidc' | 'uriProblem' | 'signIn' | 'dismissable'
>;

export function useOidcBridge(api: Api): OidcPart {
  const redirectUri = useField(api.oidcRedirectUri);
  const redirectUriProblem = useValue(api.oidcRedirectUriProblem);
  const trustServer = useValue(api.oidcTrustServer);
  const serverNeedsTrust = useValue(api.oidcServerNeedsTrust);
  const staySignedIn = useValue(api.oidcStaySignedIn);
  const uriUsesOidc = useValue(api.uriUsesOidc);
  const uriProblem = useValue(api.uriProblem);
  const waitingAt = useValue(api.signInWaitingAt);
  const endedMessage = useValue(api.signInEndedMessage);
  const dismissable = useValue(api.dismissable);

  return useMemo(
    () => ({
      oidc: {
        redirectUri: redirectUri.value,
        setRedirectUri: (value) => api.oidcRedirectUri.set(value),
        redirectUriProblem,
        trustServer,
        setTrustServer: (value) => api.oidcTrustServer.set(value),
        serverNeedsTrust,
        staySignedIn,
        setStaySignedIn: (value) => api.oidcStaySignedIn.set(value)
      },
      uriUsesOidc,
      uriProblem,
      signIn: { waitingAt, openPageAgain: api.openSignInPageAgain, endedMessage },
      dismissable
    }),
    [
      api,
      redirectUri.value,
      redirectUriProblem,
      trustServer,
      serverNeedsTrust,
      staySignedIn,
      uriUsesOidc,
      uriProblem,
      waitingAt,
      endedMessage,
      dismissable
    ]
  );
}
