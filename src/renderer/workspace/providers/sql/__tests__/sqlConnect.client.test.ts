import { connectSqlRoot } from '@renderer/workspace/providers/sql/sqlConnect';
import { describe, expect, it, vi } from 'vitest';

/**
 * A SQL root's Connect: it connects, asks for a password the profile does not save, asks to trust
 * an SSH host key, and stops on a cancel, a failure or the third try.
 */

const ROOT = { connectionId: 'pg1', connectionName: 'Analytics', configRevision: 3 };
const OFFERED = { host: 'h', port: 2200, keyType: 'ssh-ed25519', sha256: 'SHA256:x' };
const UNTRUSTED = { data: { appCode: 'HOST_KEY_UNTRUSTED', hostKey: { offered: OFFERED } } };

function fakeDeps(answers: { connect: unknown[]; password?: string | null; trust?: boolean }) {
  const connect = vi.fn(async () => {
    const next = answers.connect.shift();
    if (next !== undefined) throw next;
  });
  const deps = {
    trpc: {
      providerProfiles: {
        connect: { mutate: connect },
        setSessionPassword: { mutate: vi.fn(async () => undefined) },
        trustHostKey: { mutate: vi.fn(async () => undefined) }
      }
    },
    toast: { success: vi.fn(), error: vi.fn() },
    passwordPrompt: { ask: vi.fn(async () => answers.password ?? null) },
    confirm: { ask: vi.fn(async () => answers.trust ?? false) }
  };
  return { deps, connect, run: () => connectSqlRoot(deps as never, ROOT) };
}

describe('connectSqlRoot', () => {
  it('connects and says so', async () => {
    const { deps, connect, run } = fakeDeps({ connect: [] });
    expect(await run()).toBe('connected');
    expect(connect).toHaveBeenCalledWith({ connectionId: 'pg1' });
    expect(deps.toast.success).toHaveBeenCalledWith('Connected to "Analytics"');
  });

  it('asks for the password, holds it for the revision the menu read, and connects again', async () => {
    const { deps, connect, run } = fakeDeps({
      connect: [new Error('PASSWORD_REQUIRED')],
      password: 'secret'
    });
    expect(await run()).toBe('connected');
    expect(deps.trpc.providerProfiles.setSessionPassword.mutate).toHaveBeenCalledWith({
      connectionId: 'pg1',
      configRevision: 3,
      password: 'secret'
    });
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('says the server refused the typed password, with its words, and asks again', async () => {
    const refused = Object.assign(new Error('PASSWORD_REQUIRED'), {
      data: { passwordRefused: 'password authentication failed for user "ana"' }
    });
    const { deps, run } = fakeDeps({ connect: [new Error('PASSWORD_REQUIRED'), refused] });
    deps.passwordPrompt.ask.mockResolvedValueOnce('wrong' as never);
    expect(await run()).toBe('cancelled');
    expect(deps.passwordPrompt.ask.mock.calls).toEqual([
      [{ message: '"Analytics" does not store its password.' }],
      [
        {
          message: 'The server refused the password for "Analytics". Type it again.',
          error: 'password authentication failed for user "ana"'
        }
      ]
    ]);
  });

  it('stops with no error when the user cancels the password', async () => {
    const { deps, connect, run } = fakeDeps({ connect: [new Error('PASSWORD_REQUIRED')] });
    expect(await run()).toBe('cancelled');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(deps.toast.error).not.toHaveBeenCalled();
  });

  it('trusts an untrusted SSH host key on Trust and connect, then connects again', async () => {
    const { deps, connect, run } = fakeDeps({ connect: [UNTRUSTED], trust: true });
    expect(await run()).toBe('connected');
    expect(deps.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Trust and connect' })
    );
    expect(deps.trpc.providerProfiles.trustHostKey.mutate).toHaveBeenCalledWith({
      connectionId: 'pg1',
      hostKey: OFFERED
    });
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('records no key when the user declines it', async () => {
    const { deps, run } = fakeDeps({ connect: [UNTRUSTED], trust: false });
    expect(await run()).toBe('cancelled');
    expect(deps.trpc.providerProfiles.trustHostKey.mutate).not.toHaveBeenCalled();
  });

  it('shows another failure with its detail and asks nothing', async () => {
    const { deps, run } = fakeDeps({ connect: [new Error('connection refused')] });
    expect(await run()).toBe('failed');
    expect(deps.toast.error).toHaveBeenCalledWith('Failed to connect', {
      detail: 'connection refused'
    });
    expect(deps.passwordPrompt.ask).not.toHaveBeenCalled();
    expect(deps.confirm.ask).not.toHaveBeenCalled();
  });

  it('stops after the third try', async () => {
    const required = () => new Error('PASSWORD_REQUIRED');
    const { deps, connect, run } = fakeDeps({
      connect: [required(), required(), required()],
      password: 'wrong'
    });
    expect(await run()).toBe('failed');
    expect(connect).toHaveBeenCalledTimes(3);
    // No prompt after the last try: its answer would go unused.
    expect(deps.passwordPrompt.ask).toHaveBeenCalledTimes(2);
    expect(deps.toast.error).toHaveBeenCalledWith('Could not connect to "Analytics"');
  });
});
