import { describe, expect, it } from 'bun:test';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { checkWriteProtection } from '@shared/writeProtection';

/**
 * The digest of a confirmed write. The renderer and the sidecar compute it apart, so its encoding
 * is pinned against an independent encoder (Python `json.dumps` with compact separators and
 * `ensure_ascii=False`, then SHA-256).
 */
describe('writeConfirmationDigest', () => {
  it('matches the independent encoder', async () => {
    expect(
      await writeConfirmationDigest({
        connectionId: 'conn1',
        configRevision: 1,
        database: 'testdb',
        code: 'db.orders.deleteMany({})'
      })
    ).toBe('06cf60a4e3b461cf3261ef316b92c81d296276374f5904ad5504b2606f8a2522');
  });

  it('matches it for non-ASCII text, quotes and a newline', async () => {
    expect(
      await writeConfirmationDigest({
        connectionId: 'cé',
        configRevision: 7,
        database: 'café',
        code: 'db.c.find({ a: "é" })\n'
      })
    ).toBe('d57db301224e30365d12598b97a041cd887689860bdaff5c9281a11cb8068639');
  });

  it('changes with the connection, the revision, the database and the code', async () => {
    const base = {
      connectionId: 'conn1',
      configRevision: 1,
      database: 'testdb',
      code: 'db.orders.deleteMany({})'
    };
    const digest = await writeConfirmationDigest(base);
    for (const variant of [
      { ...base, connectionId: 'conn2' },
      { ...base, configRevision: 2 },
      { ...base, database: 'other' },
      { ...base, code: 'db.orders.deleteMany({ a: 1 })' }
    ]) {
      expect(await writeConfirmationDigest(variant)).not.toBe(digest);
    }
  });
});

describe('the text scan names the guarded Db methods', () => {
  it.each([
    ['db.dropCollection("x")', 'dropCollection'],
    ['db.createCollection("x")', 'createCollection'],
    ['db.removeUser("bob")', 'removeUser'],
    ['db.setProfilingLevel(2)', 'setProfilingLevel'],
    // A space before the bracket is the same call.
    ['db.createCollection ("x")', 'createCollection']
  ])('%s', (code, label) => {
    expect(checkWriteProtection({ enabled: true }, 'shop', code)).toContain(label);
  });
});
