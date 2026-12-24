/**
 * The connection menu's Sign Out for a MONGODB-OIDC connection, and the rule that decides which
 * connections have it (`profileUsesOidc`).
 */
import { profileUsesOidc } from '@renderer/features/oidcSignIn/oidcProfile';
import { createOidcSignOut } from '@renderer/features/sidebar/menu/sidebar.oidcSignOut';
import { describe, expect, it, vi } from 'vitest';

function setup(fail?: Error) {
  const mutate = vi.fn(async (_input: { connectionId: string }) => {
    if (fail) throw fail;
  });
  const toast = { success: vi.fn(), error: vi.fn() };
  const closeMenu = vi.fn();
  const ctx = { deps: { trpc: { connectionTree: { oidcSignOut: { mutate } } }, toast } };
  const signOut = createOidcSignOut(ctx as never, closeMenu);
  return { signOut, mutate, toast, closeMenu };
}

const TARGET = { type: 'connection', connectionId: 'conn-1', connectionName: 'Corp' } as const;

describe('Sign Out', () => {
  it('closes the menu, signs out, and says the app forgot the sign-in', async () => {
    const { signOut, mutate, toast, closeMenu } = setup();
    await signOut(TARGET);
    expect(closeMenu).toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledWith({ connectionId: 'conn-1' });
    expect(toast.success).toHaveBeenCalledWith(
      'Signed out of "Corp". Monghoul forgot the sign-in, so the next connect opens your browser.'
    );
  });

  it('says why a sign-out failed', async () => {
    const { signOut, toast } = setup(new Error('sidecar down'));
    await signOut(TARGET);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Failed to sign out', { detail: 'sidecar down' });
  });
});

describe('profileUsesOidc', () => {
  it('is true for the OIDC method and for a connection string that names MONGODB-OIDC', () => {
    expect(profileUsesOidc({ authMethod: 'oidc', uri: 'mongodb://h:1' })).toBe(true);
    expect(
      profileUsesOidc({ authMethod: 'none', uri: 'mongodb://h:1/?authMechanism=MONGODB-OIDC' })
    ).toBe(true);
  });

  it('is false for another method, a machine sign-in string and an unknown profile', () => {
    expect(profileUsesOidc({ authMethod: 'scram-sha-256', uri: 'mongodb://u@h:1' })).toBe(false);
    expect(
      profileUsesOidc({
        uri: 'mongodb://h:1/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure'
      })
    ).toBe(false);
    expect(profileUsesOidc(undefined)).toBe(false);
  });
});
