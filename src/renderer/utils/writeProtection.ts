import type { ConfirmProtection } from '@renderer/platform/services';
import { isProtectedTarget, type WriteProtectionInput } from '@shared/writeProtection';

export { checkWriteProtection } from '@shared/writeProtection';

/** What a call site needs to raise one administration action to a protected confirmation. */
export interface AdminProtection {
  /**
   * The flag to send **once the user has confirmed** — the caller returns early on cancel, so
   * reaching the mutation is the confirmation. `undefined` rather than `false` when nothing is
   * protected, to keep the field off the wire entirely.
   */
  bypass: true | undefined;
  /**
   * Spread into `confirm.ask`. It carries two things: the danger treatment, and the `protection`
   * struct `ConfirmProvider` draws the write-protection strip from.
   *
   * A struct rather than a sentence to put in front of the question, so the dialog names the
   * collection once and marks it; a call site writes only its own question. See
   * `ConfirmProtection`.
   */
  confirmProps: { variant: 'danger'; protection: ConfirmProtection } | Record<string, never>;
}

/**
 * Whether an administration action targets write-protected scope, and how to say so. These actions
 * (a sidebar drop, a rename, an index change) have no query text for `checkWriteProtection`, so
 * they use `isProtectedTarget`; this wrapper words the warning and sets `bypassWriteProtection` the
 * same at every call site. The sidecar enforces it regardless (`assertNotWriteProtected` in
 * `sidecar/connections/connectionTree.ts`); this makes the refusal a dialog rather than an error
 * toast. Omit `collectionName` for a database-wide action, which asks the broader question.
 */
export function adminProtection(
  connection: { name?: string; writeProtection?: WriteProtectionInput } | undefined,
  dbName: string,
  collectionName?: string
): AdminProtection {
  if (!isProtectedTarget(connection?.writeProtection, dbName, collectionName)) {
    return { bypass: undefined, confirmProps: {} };
  }

  return {
    bypass: true,
    confirmProps: {
      variant: 'danger',
      protection: {
        connectionName: connection?.name ?? 'this connection',
        dbName,
        collectionName
      }
    }
  };
}
