/**
 * Connect for a SQL root in the sidebar, as a MongoDB connection's menu has.
 * `providerProfiles.connect` opens one client of the engine; the root's status event then shows it
 * connected. A profile that saves no password asks for one through the session password prompt,
 * and an SSH server whose key the profile has not recorded asks the trust dialog, as MongoDB's
 * Connect does. A typed password the server refuses is forgotten by the sidecar, so the next try
 * asks again. The tries are bounded, as MongoDB's prompt is.
 */
import type { AppDeps } from '@renderer/platform/deps';
import { askTrustHostKey, untrustedHostKey } from '@renderer/platform/hostKeyTrust';
import { refusedPasswordText } from '../passwordRefusal';
import { askSessionPassword } from '../sessionPassword';

export type SqlConnectOutcome = 'connected' | 'cancelled' | 'failed';

/** The root a Connect names: the profile and the revision its menu read. */
export interface SqlConnectRoot {
  connectionId: string;
  connectionName: string;
  configRevision: number;
}

/** How many times to ask for a password or a key before the user starts over. */
const MAX_TRIES = 3;

/** `PASSWORD_REQUIRED` is the sidecar's code, not a sentence. */
const isPasswordRequired = (error: unknown) =>
  error instanceof Error && error.message.includes('PASSWORD_REQUIRED');

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function connectSqlRoot(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'passwordPrompt' | 'confirm'>,
  root: SqlConnectRoot
): Promise<SqlConnectOutcome> {
  const { connectionId, connectionName } = root;
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    try {
      await deps.trpc.providerProfiles.connect.mutate({ connectionId });
      deps.toast.success(`Connected to "${connectionName}"`);
      return 'connected';
    } catch (error) {
      // A prompt on the last try would ask for something no try then uses.
      const last = attempt === MAX_TRIES - 1;
      if (isPasswordRequired(error)) {
        if (last) break;
        const held = await askSessionPassword(
          deps,
          { id: connectionId, name: connectionName, configRevision: root.configRevision },
          refusedPasswordText(error)
        );
        if (!held) return 'cancelled';
        continue;
      }
      const offered = untrustedHostKey(error);
      if (!offered) {
        deps.toast.error('Failed to connect', { detail: messageOf(error) });
        return 'failed';
      }
      if (last) break;
      if (!(await askTrustHostKey(deps.confirm, offered, 'Trust and connect'))) return 'cancelled';
      try {
        await deps.trpc.providerProfiles.trustHostKey.mutate({ connectionId, hostKey: offered });
      } catch (trustError) {
        deps.toast.error('Failed to connect', { detail: messageOf(trustError) });
        return 'failed';
      }
    }
  }
  deps.toast.error(`Could not connect to "${connectionName}"`);
  return 'failed';
}
