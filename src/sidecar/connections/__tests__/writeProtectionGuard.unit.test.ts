import { describe, expect, it } from 'bun:test';
import type { WriteProtectionInput } from '@shared/writeProtection';
import { assertNotWriteProtected } from '@sidecar/connections/writeProtectionGuard';
import { TRPCError } from '@trpc/server';

/**
 * The guard every destructive administration procedure calls, tested directly.
 *
 * Without it, protection would cover queries only: a protected connection could drop a database
 * from the sidebar on one click, while the same `dropDatabase()` in a query tab was refused. Two
 * things are contract: the guard THROWS (a procedure cannot forget to check a returned flag), and
 * it throws FORBIDDEN, so the renderer can tell "you may not" from "that failed".
 */

const connection = (writeProtection?: WriteProtectionInput) => ({
  name: 'Production',
  writeProtection
});

const ALL = { enabled: true } satisfies WriteProtectionInput;
const BY_DB = { enabled: true, protectedDatabases: ['shop'] } satisfies WriteProtectionInput;
const BY_COLL = { enabled: true, protectedCollections: ['orders'] } satisfies WriteProtectionInput;

function attempt(
  writeProtection: WriteProtectionInput | undefined,
  dbName: string,
  collectionName: string | undefined,
  bypass?: boolean
): TRPCError | null {
  try {
    assertNotWriteProtected(
      connection(writeProtection),
      'dropCollection',
      dbName,
      collectionName,
      bypass
    );
    return null;
  } catch (error) {
    return error as TRPCError;
  }
}

describe('assertNotWriteProtected — allowing', () => {
  it('allows anything when protection is off', () => {
    expect(attempt(undefined, 'shop', 'orders')).toBeNull();
    expect(attempt({ enabled: false, protectedDatabases: ['shop'] }, 'shop', 'orders')).toBeNull();
  });

  it('allows a target outside the protected list', () => {
    expect(attempt(BY_DB, 'scratch', 'orders')).toBeNull();
    expect(attempt(BY_COLL, 'shop', 'audit')).toBeNull();
  });

  it('allows the action once the user has confirmed it', () => {
    // The handshake: the renderer asks, then re-sends with `bypassWriteProtection`. The sidecar
    // is still the boundary, and this is the only thing that opens it.
    expect(attempt(ALL, 'shop', 'orders', true)).toBeNull();
    expect(attempt(BY_DB, 'shop', undefined, true)).toBeNull();
  });

  it('treats an absent bypass the same as false', () => {
    expect(attempt(ALL, 'shop', 'orders', undefined)?.code).toBe('FORBIDDEN');
    expect(attempt(ALL, 'shop', 'orders', false)?.code).toBe('FORBIDDEN');
  });
});

describe('assertNotWriteProtected — refusing', () => {
  it('refuses with FORBIDDEN rather than BAD_REQUEST', () => {
    const error = attempt(ALL, 'shop', 'orders');
    expect(error).toBeInstanceOf(TRPCError);
    expect(error?.code).toBe('FORBIDDEN');
  });

  it('names the action, the target and the connection in the message', () => {
    const error = attempt(ALL, 'shop', 'orders');
    expect(error?.message).toBe(
      'Write protection blocked: dropCollection on "shop.orders". Connection "Production" is write-protected.'
    );
  });

  it('names a whole-database target by the database alone', () => {
    const error = attempt(BY_DB, 'shop', undefined);
    expect(error?.message).toContain('on "shop".');
    expect(error?.message).not.toContain('shop.undefined');
  });

  it('protects everything when protection is on with no list', () => {
    expect(attempt(ALL, 'anything', 'at-all')?.code).toBe('FORBIDDEN');
    expect(attempt(ALL, 'anything', undefined)?.code).toBe('FORBIDDEN');
  });

  it('refuses a whole-database action when only COLLECTIONS are listed', () => {
    // A database-level action reaches every collection in it, protected ones included, so a
    // collection filter has to count here — otherwise `dropDatabase` walks around the list.
    expect(attempt(BY_COLL, 'shop', undefined)?.code).toBe('FORBIDDEN');
    expect(attempt(BY_COLL, 'unrelated', undefined)?.code).toBe('FORBIDDEN');
  });

  it('refuses a protected collection in an unprotected database', () => {
    expect(attempt(BY_COLL, 'scratch', 'orders')?.code).toBe('FORBIDDEN');
  });

  it('refuses every collection of a protected database', () => {
    expect(attempt(BY_DB, 'shop', 'anything')?.code).toBe('FORBIDDEN');
  });

  it('matches names exactly — no prefix, case or substring leniency', () => {
    expect(attempt(BY_DB, 'shop_staging', 'orders')).toBeNull();
    expect(attempt(BY_DB, 'Shop', 'orders')).toBeNull();
    expect(attempt(BY_COLL, 'scratch', 'orders_archive')).toBeNull();
    expect(attempt(BY_COLL, 'scratch', 'Orders')).toBeNull();
  });

  it('carries whatever action name the caller passed', () => {
    const error = (() => {
      try {
        assertNotWriteProtected(connection(ALL), 'renameDatabase', 'shop', undefined, false);
        return null;
      } catch (e) {
        return e as TRPCError;
      }
    })();
    expect(error?.message).toContain('Write protection blocked: renameDatabase on "shop"');
  });
});
