import { askTrustHostKey, untrustedHostKey } from '@renderer/platform/hostKeyTrust';
import { describe, expect, it, vi } from 'vitest';

/** The SSH host-key trust dialog's two halves. */

const OFFERED = { host: 'h', port: 2200, keyType: 'ssh-rsa', sha256: 'SHA256:x' };

describe('untrustedHostKey', () => {
  it('reads the offered key from the error data, never from the text', () => {
    const data = { appCode: 'HOST_KEY_UNTRUSTED', hostKey: { offered: OFFERED, recorded: null } };
    expect(untrustedHostKey({ data })).toEqual(OFFERED);
    expect(untrustedHostKey(new Error('HOST_KEY_UNTRUSTED'))).toBeNull();
  });

  it('answers null for another code, a missing key, and a value that is not an error', () => {
    const changed = { appCode: 'HOST_KEY_CHANGED', hostKey: { offered: OFFERED, recorded: null } };
    expect(untrustedHostKey({ data: changed })).toBeNull();
    expect(untrustedHostKey({ data: { appCode: 'HOST_KEY_UNTRUSTED' } })).toBeNull();
    expect(untrustedHostKey(null)).toBeNull();
    expect(untrustedHostKey(undefined)).toBeNull();
  });
});

describe('askTrustHostKey', () => {
  it('asks with the server, the key type and the fingerprint, and answers what the user chose', async () => {
    const confirm = { ask: vi.fn(async () => false) };
    expect(await askTrustHostKey(confirm, OFFERED, 'Trust and test')).toBe(false);
    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Trust this SSH server?',
      message:
        "Monghoul has no trusted host key for h:2200. Check that this fingerprint matches the server's host key, then trust it.",
      details: 'ssh-rsa SHA256:x',
      confirmLabel: 'Trust and test',
      variant: 'primary'
    });
  });
});
