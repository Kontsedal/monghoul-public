/**
 * The connection modal's SSH host key.
 *
 * A Test to an SSH server whose key is not trusted yet asks the user to trust it. The trust lasts
 * for this editor session: the key goes with every later Test, and the Save stores it. The server
 * stores it only when it names the saved SSH server, so a key trusted before the user changed
 * the host is dropped. The Security tab shows the saved profile's recorded key and can forget it.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { createMutation, signal } from '@kontsedal/olas-core';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { askTrustHostKey, untrustedHostKey } from '@renderer/platform/hostKeyTrust';
import type { OfferedHostKey, SSHHostKey } from '@shared/connectionTypes';

/**
 * What the host key reads of the edited profile: its ID and its SSH server. A MongoDB seed and a
 * PostgreSQL profile both give it.
 */
export interface HostKeyProfile {
  id: string;
  sshConfig?: { host: string; port: number; hostKey?: SSHHostKey } | undefined;
}

export interface ConnectionModalHostKey {
  /** The saved profile's recorded key, or `null`. `null` after a forget. */
  recorded: ReturnType<typeof signal<SSHHostKey | null>>;
  /** The trusted key for a write's input, or nothing. */
  trustedInput(): { trustedHostKey?: OfferedHostKey };
  /**
   * Runs a test, and when the server's key is not trusted yet asks the user and runs it once
   * more. `false`: the user did not trust the key, or `isCurrent` says the test was cancelled
   * while the question was open. Any other failure rejects.
   */
  withTrust(runTest: () => Promise<unknown>, isCurrent?: () => boolean): Promise<boolean>;
  /** Asks, then removes the recorded key, so the next connection asks again. */
  forget(): Promise<void>;
}

export function createConnectionModalHostKey(
  ctx: Ctx,
  connection: HostKeyProfile | undefined
): ConnectionModalHostKey {
  const recorded = signal<SSHHostKey | null>(connection?.sshConfig?.hostKey ?? null);
  let trusted: OfferedHostKey | undefined;

  const forgetHostKey = createMutation(ctx, {
    id: 'providerProfiles.forgetHostKey',
    mutate: (vars: { connectionId: string }, { signal: abort }) =>
      ctx.deps.trpc.providerProfiles.forgetHostKey.mutate(vars, { signal: abort })
  });

  async function withTrust(
    runTest: () => Promise<unknown>,
    isCurrent: () => boolean = () => true
  ): Promise<boolean> {
    try {
      await runTest();
      return true;
    } catch (error) {
      const offered = untrustedHostKey(error);
      if (!offered) throw error;
      if (!(await askTrustHostKey(ctx.deps.confirm, offered, 'Trust and test'))) return false;
      trusted = offered;
      // A Cancel while the question was open ended the test: the key stays trusted for the next
      // Test, and no second network test runs for an answer the form drops.
      if (!isCurrent()) return false;
      await runTest();
      return true;
    }
  }

  async function forget(): Promise<void> {
    if (!connection) return;
    const ssh = connection.sshConfig;
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Forget this host key?',
      message: `The next connection to ${ssh?.host}:${ssh?.port} asks you to trust the server's key again.`,
      confirmLabel: 'Forget key',
      variant: 'danger'
    });
    if (!confirmed) return;
    try {
      await forgetHostKey.run({ connectionId: connection.id });
      recorded.set(null);
      // The readers of the profile records read them again; the editor reads the key from
      // `providerProfiles.get` when it opens.
      void bindFor(ctx.deps.trpc, profilesQuery).invalidate();
    } catch (error) {
      ctx.deps.toast.error('Failed to forget the host key', {
        detail: error instanceof Error ? error.message : undefined
      });
    }
  }

  return {
    recorded,
    trustedInput: () => (trusted ? { trustedHostKey: trusted } : {}),
    withTrust,
    forget
  };
}
