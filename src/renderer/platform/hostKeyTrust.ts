/**
 * The SSH host-key trust dialog.
 *
 * A connect or a test to an SSH server whose key the profile has not recorded fails with
 * `HOST_KEY_UNTRUSTED`, and the error's data carries the key the server offered. The sidebar's
 * Connect and the connection modal's Test ask the user here, and only a "trust" answer records
 * the key. The renderer reads the key from the error's data, never from its text.
 */
import type { HostKeyErrorData, OfferedHostKey } from '@shared/connectionTypes';
import { HOST_KEY_UNTRUSTED } from '@shared/providers/providerErrors';
import type { ConfirmService } from './services';

/** The key the server offered, when `err` is a `HOST_KEY_UNTRUSTED` rejection; else `null`. */
export function untrustedHostKey(err: unknown): OfferedHostKey | null {
  const data = (err as { data?: { appCode?: string; hostKey?: HostKeyErrorData } } | null)?.data;
  if (data?.appCode !== HOST_KEY_UNTRUSTED || !data.hostKey) return null;
  return data.hostKey.offered;
}

/** Asks the user to trust the offered key. `true` only for the trust button. */
export function askTrustHostKey(
  confirm: ConfirmService,
  offered: OfferedHostKey,
  confirmLabel: 'Trust and connect' | 'Trust and test'
): Promise<boolean> {
  return confirm.ask({
    title: 'Trust this SSH server?',
    message:
      `Monghoul has no trusted host key for ${offered.host}:${offered.port}. ` +
      "Check that this fingerprint matches the server's host key, then trust it.",
    details: `${offered.keyType} ${offered.sha256}`,
    confirmLabel,
    variant: 'primary'
  });
}
