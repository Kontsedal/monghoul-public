/**
 * The PostgreSQL secrets held for this run only. A secret the user typed with Save password off
 * lives here, never on disk; the sidecar dies with the app, so nothing outlives the session.
 *
 * Each value is held for one profile, one configuration revision and one purpose: `database`
 * (the database password) or `ssh` (reserved: the SSH password always persists). A value
 * of an older revision is never read. A save that raises the revision moves the values to the
 * new revision unless it changed the identity they were typed for, or set or cleared
 * them itself.
 */

export type SessionSecretPurpose = 'database' | 'ssh';

const held = new Map<string, string>();

function keyOf(connectionId: string, revision: number, purpose: SessionSecretPurpose): string {
  return JSON.stringify([connectionId, revision, purpose]);
}

/** The value held for this profile, revision and purpose, if any. */
export function sessionSecret(
  connectionId: string,
  revision: number,
  purpose: SessionSecretPurpose
): string | undefined {
  return held.get(keyOf(connectionId, revision, purpose));
}

/**
 * A profile's database password as a run finds it: a value typed for this run at
 * this revision stands in for no readable stored one. `credentialsRequired`: the profile cannot
 * connect until the user types it, which is what `postgresqlTarget` refuses.
 */
export function databasePasswordState(
  connectionId: string,
  revision: number,
  stored: 'stored' | 'unreadable' | 'none',
  savePassword: boolean
): {
  password: 'stored' | 'unreadable' | 'none' | 'session';
  hasPassword: boolean;
  credentialsRequired: boolean;
} {
  const held =
    stored !== 'stored' && sessionSecret(connectionId, revision, 'database') !== undefined;
  const password = held ? 'session' : stored;
  const hasPassword = password === 'stored' || password === 'session';
  return {
    password,
    hasPassword,
    credentialsRequired: !hasPassword && (stored === 'unreadable' || !savePassword)
  };
}

/** Holds a value for this profile, revision and purpose, in place of any value held before. */
export function holdSessionSecret(
  connectionId: string,
  revision: number,
  purpose: SessionSecretPurpose,
  value: string
): void {
  forgetSessionSecret(connectionId, purpose);
  held.set(keyOf(connectionId, revision, purpose), value);
}

/** Forgets the profile's value for one purpose, at every revision. */
export function forgetSessionSecret(connectionId: string, purpose: SessionSecretPurpose): void {
  for (const key of [...held.keys()]) {
    const [id, , kind] = JSON.parse(key) as [string, number, SessionSecretPurpose];
    if (id === connectionId && kind === purpose) held.delete(key);
  }
}

/** Forgets every value of the profile: its delete. */
export function forgetSessionSecrets(connectionId: string): void {
  forgetSessionSecret(connectionId, 'database');
  forgetSessionSecret(connectionId, 'ssh');
}

/**
 * A save raised the revision from `from` to `to`: each value of `from` moves to `to`, unless
 * `keep(purpose)` is false, and then it goes. A value of any other revision goes too.
 */
export function moveSessionSecrets(
  connectionId: string,
  from: number,
  to: number,
  keep: (purpose: SessionSecretPurpose) => boolean
): void {
  for (const purpose of ['database', 'ssh'] as const) {
    const value = sessionSecret(connectionId, from, purpose);
    forgetSessionSecret(connectionId, purpose);
    if (value !== undefined && keep(purpose)) held.set(keyOf(connectionId, to, purpose), value);
  }
}
