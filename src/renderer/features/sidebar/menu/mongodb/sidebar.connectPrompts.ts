/**
 * The connect that asks: an SSH host key to trust, and a password the profile does not store. The
 * menu's Connect, a tree row's expand and a list's refresh share it.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { signInToastKey } from '@renderer/features/oidcSignIn/oidcSignIn.controller';
import { askTrustHostKey, untrustedHostKey } from '@renderer/platform/hostKeyTrust';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { SidebarInputs } from '../../sidebar.inputs';
import type { ConnectOutcome } from '../../sidebar.types';
import type { SidebarWrites } from '../../sidebar.writes';

export interface ConnectPromptsCollaborators
  extends Pick<SidebarInputs, 'connections'>,
    Pick<SidebarWrites, 'connectMutation'> {
  /** `providerProfiles.trustHostKey`: records the key the user trusted. */
  trustHostKeyMutation: SidebarWrites['trustHostKeyMutation'];
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
}

export interface ConnectPrompts {
  /** `PASSWORD_REQUIRED` or an untrusted SSH host key: the connect needs the user first. */
  needsConnectPrompt: (error: unknown) => boolean;
  /**
   * Connect, asking to trust an unknown host key and for an unsaved password until it works.
   * With a `PASSWORD_REQUIRED` cause it starts at the prompt.
   * `treeItemId` is the row that spins, the connection's own by default.
   */
  connectWithPrompts: (
    connectionId: string,
    connectionName: string,
    treeItemId?: string,
    cause?: unknown
  ) => Promise<ConnectOutcome>;
}

export function createConnectPrompts(
  ctx: Ctx,
  collaborators: ConnectPromptsCollaborators
): ConnectPrompts {
  const { connections, connectMutation, trustHostKeyMutation, addLoadingKey, removeLoadingKey } =
    collaborators;

  /** Connect, asking to trust an unknown host key once. `false` when declined. */
  async function connectTrusting(
    vars: { connectionId: string; password?: string; configRevision?: number },
    cause?: unknown
  ): Promise<boolean> {
    let offered = untrustedHostKey(cause);
    if (!offered) {
      try {
        await connectMutation.run(vars);
        return true;
      } catch (error) {
        offered = untrustedHostKey(error);
        if (!offered) throw error;
      }
    }
    if (!(await askTrustHostKey(ctx.deps.confirm, offered, 'Trust and connect'))) return false;
    await trustHostKeyMutation.run({ connectionId: vars.connectionId, hostKey: offered });
    await connectMutation.run(vars);
    return true;
  }

  async function connectWithPrompts(
    connectionId: string,
    connectionName: string,
    treeItemId = encodeTreeId('connection', connectionId),
    cause?: unknown
  ): Promise<ConnectOutcome> {
    if (isPasswordRequired(cause)) {
      return promptAndRetry(connectionId, connectionName, treeItemId);
    }
    try {
      addLoadingKey(treeItemId);
      if (!(await connectTrusting({ connectionId }, cause))) return 'key-not-trusted';
      ctx.deps.toast.success(`Connected to "${connectionName}"`);
      return 'connected';
    } catch (error) {
      // Only the sidecar sees the stored URI, so it decides a password is needed.
      if (isPasswordRequired(error)) {
        return promptAndRetry(connectionId, connectionName, treeItemId);
      }
      // Reported here rather than by the mutation, so the line above can swallow the signal
      // without the wrapper having already shouted `PASSWORD_REQUIRED` at the user. The key
      // joins this toast and a failed OIDC sign-in's toast into one (`oidcSignIn.controller.ts`).
      ctx.deps.toast.error('Failed to connect', {
        detail: errorMessage(error, 'Unknown error'),
        key: signInToastKey(connectionId)
      });
      return 'failed';
    } finally {
      removeLoadingKey(treeItemId);
    }
  }

  /** `PASSWORD_REQUIRED` is a constant, not a sentence: matching prose is how this breaks. */
  function isPasswordRequired(error: unknown): boolean {
    return error instanceof Error && error.message.includes('PASSWORD_REQUIRED');
  }

  function needsConnectPrompt(error: unknown): boolean {
    return isPasswordRequired(error) || untrustedHostKey(error) !== null;
  }

  /** Bounded: a prompt that resolves at once (no bridge, a test fake) would otherwise spin. */
  const MAX_PASSWORD_ATTEMPTS = 3;

  /**
   * The sidecar drops a rejected password, so each retry is clean. Cancel is `null`; an empty
   * string is a real password and is sent.
   */
  async function promptAndRetry(
    connectionId: string,
    connectionName: string,
    treeItemId: string
  ): Promise<ConnectOutcome> {
    let error: string | undefined;
    try {
      for (let attempt = 0; attempt < MAX_PASSWORD_ATTEMPTS; attempt++) {
        // The revision the prompt shows: the sidecar holds the answer only while the profile is
        // still there, so an edit meanwhile cannot send it to another server.
        const configRevision =
          connections.peek().find((connection) => connection.id === connectionId)?.configRevision ??
          1;
        const password = await ctx.deps.passwordPrompt.ask({
          message: `"${connectionName}" does not store its password.`,
          error
        });
        if (password === null) return 'password-cancelled';

        try {
          addLoadingKey(treeItemId);
          // The password can open the way to an SSH server whose key is not trusted yet.
          if (!(await connectTrusting({ connectionId, password, configRevision }))) {
            return 'key-not-trusted';
          }
          ctx.deps.toast.success(`Connected to "${connectionName}"`);
          return 'connected';
        } catch (retryError) {
          if (!isPasswordRequired(retryError)) {
            // Something else went wrong with the answer in hand — a refused host, a dead tunnel.
            // Asking for the password again would be a lie about what failed.
            ctx.deps.toast.error('Failed to connect', {
              detail: errorMessage(retryError, 'Unknown error')
            });
            return 'failed';
          }
          error = 'That password was not accepted.';
        } finally {
          removeLoadingKey(treeItemId);
        }
      }
      ctx.deps.toast.error(`Could not connect to "${connectionName}": password not accepted`);
      return 'failed';
    } finally {
      removeLoadingKey(treeItemId);
    }
  }

  return { needsConnectPrompt, connectWithPrompts };
}
