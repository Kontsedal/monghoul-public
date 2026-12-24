/**
 * The edit form's warning when a change makes TLS weaker while a saved password stays saved
 * (the save keeps a saved password across a TLS edit), so the form says so and the user can turn
 * off Save password. The PostgreSQL, ClickHouse and Redis forms use it, under the TLS mode and
 * beside Save password. A host on this computer gets none, as it gets no plain-text warning.
 */

export const TLS_WEAKER_TEXT =
  'TLS is weaker after this change, and Monghoul keeps the saved password and sends it over the weaker connection. To remove it, turn off Save password.';

/** How much a TLS mode checks: 0 off, 1 TLS with no certificate check, 2 a checked certificate. */
export function tlsStrength(mode: string, skipCheck = false): number {
  if (mode === 'disable') return 0;
  return mode === 'require' || skipCheck ? 1 : 2;
}

/**
 * The warning, or null: an edit of a profile whose stored password the save keeps, to a weaker
 * TLS. `passwordKept` is the secret box's `stored` state, so a Clear ends it, and
 * `before` is the stored profile's strength, which a Reload reads again.
 */
export function tlsWeakerText(input: {
  mode: 'add' | 'edit';
  passwordKept: boolean;
  savePassword: boolean;
  before: number;
  after: number;
  loopback: boolean;
}): string | null {
  const weaker = input.after < input.before;
  return input.mode === 'edit' &&
    input.passwordKept &&
    input.savePassword &&
    weaker &&
    !input.loopback
    ? TLS_WEAKER_TEXT
    : null;
}
