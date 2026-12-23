import { describe, expect, it } from 'bun:test';
import {
  checkWriteProtection,
  detectDestructiveOperations,
  isProtectedTarget,
  protectsMore
} from '@shared/writeProtection';

describe('detectDestructiveOperations', () => {
  it('detects delete operations', () => {
    expect(detectDestructiveOperations("db.collection('x').deleteOne({})")).toContain('deleteOne');
    expect(detectDestructiveOperations("db.collection('x').deleteMany({})")).toContain(
      'deleteMany'
    );
    expect(detectDestructiveOperations("db.collection('x').findOneAndDelete({})")).toContain(
      'findOneAndDelete'
    );
    expect(detectDestructiveOperations("db.collection('x').remove({})")).toContain('remove');
  });

  it('detects update operations', () => {
    expect(detectDestructiveOperations("db.collection('x').updateOne({}, {})")).toContain(
      'updateOne'
    );
    expect(detectDestructiveOperations("db.collection('x').updateMany({}, {})")).toContain(
      'updateMany'
    );
    expect(detectDestructiveOperations("db.collection('x').replaceOne({}, {})")).toContain(
      'replaceOne'
    );
    expect(detectDestructiveOperations("db.collection('x').findOneAndUpdate({}, {})")).toContain(
      'findOneAndUpdate'
    );
    expect(detectDestructiveOperations("db.collection('x').findOneAndReplace({}, {})")).toContain(
      'findOneAndReplace'
    );
  });

  it('detects insert operations', () => {
    expect(detectDestructiveOperations("db.collection('x').insertOne({})")).toContain('insertOne');
    expect(detectDestructiveOperations("db.collection('x').insertMany([])")).toContain(
      'insertMany'
    );
  });

  it('detects drop operations', () => {
    expect(detectDestructiveOperations("db.collection('x').drop()")).toContain('drop');
    expect(detectDestructiveOperations('db.dropDatabase()')).toContain('dropDatabase');
    expect(detectDestructiveOperations("db.collection('x').dropIndex('idx')")).toContain(
      'dropIndex'
    );
    expect(detectDestructiveOperations("db.collection('x').dropIndexes()")).toContain(
      'dropIndexes'
    );
  });

  it('detects aggregation $out and $merge', () => {
    expect(detectDestructiveOperations("{ '$out': 'other' }")).toContain('$out (aggregation)');
    expect(detectDestructiveOperations('{ $out: "other" }')).toContain('$out (aggregation)');
    expect(detectDestructiveOperations("{ '$merge': { into: 'x' } }")).toContain(
      '$merge (aggregation)'
    );
    expect(detectDestructiveOperations('{ $merge: { into: "x" } }')).toContain(
      '$merge (aggregation)'
    );
  });

  it('detects index and rename operations', () => {
    expect(detectDestructiveOperations("db.collection('x').createIndex({})")).toContain(
      'createIndex'
    );
    expect(detectDestructiveOperations("db.collection('x').createIndexes([])")).toContain(
      'createIndexes'
    );
    expect(detectDestructiveOperations("db.collection('x').rename('y')")).toContain('rename');
    expect(detectDestructiveOperations("db.renameCollection('x', 'y')")).toContain(
      'renameCollection'
    );
  });

  it('detects bulkWrite', () => {
    expect(detectDestructiveOperations("db.collection('x').bulkWrite([])")).toContain('bulkWrite');
  });

  it('returns empty for read-only queries', () => {
    expect(detectDestructiveOperations("db.collection('x').find({})")).toHaveLength(0);
    expect(detectDestructiveOperations("db.collection('x').aggregate([])")).toHaveLength(0);
    expect(detectDestructiveOperations("db.collection('x').countDocuments()")).toHaveLength(0);
  });

  it('detects multiple operations', () => {
    const code = `
      db.collection('x').deleteOne({});
      db.collection('x').insertMany([]);
    `;
    const ops = detectDestructiveOperations(code);
    expect(ops).toContain('deleteOne');
    expect(ops).toContain('insertMany');
  });

  it('deduplicates same operation', () => {
    const code = `
      db.collection('a').deleteOne({});
      db.collection('b').deleteOne({});
    `;
    const ops = detectDestructiveOperations(code);
    expect(ops.filter((o) => o === 'deleteOne')).toHaveLength(1);
  });
});

describe('checkWriteProtection', () => {
  it('returns empty when protection is disabled', () => {
    const result = checkWriteProtection(
      { enabled: false },
      'mydb',
      "db.collection('x').deleteOne({})"
    );
    expect(result).toHaveLength(0);
  });

  it('returns empty when protection is undefined', () => {
    expect(
      checkWriteProtection(undefined, 'mydb', "db.collection('x').deleteOne({})")
    ).toHaveLength(0);
  });

  it('protects everything when no specific dbs/colls configured', () => {
    const result = checkWriteProtection(
      { enabled: true },
      'anydb',
      "db.collection('anything').deleteOne({})"
    );
    expect(result).toContain('deleteOne');
  });

  it('protects when database matches', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedDatabases: ['production'] },
      'production',
      "db.collection('x').deleteOne({})"
    );
    expect(result).toContain('deleteOne');
  });

  it('does not protect when database does not match', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedDatabases: ['production'] },
      'staging',
      "db.collection('x').deleteOne({})"
    );
    expect(result).toHaveLength(0);
  });

  it('protects when collection matches', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedCollections: ['users'] },
      'anydb',
      "db.collection('users').deleteOne({})"
    );
    expect(result).toContain('deleteOne');
  });

  it('does not protect when collection does not match', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedCollections: ['users'] },
      'anydb',
      "db.collection('logs').deleteOne({})"
    );
    expect(result).toHaveLength(0);
  });

  it('uses OR logic — db match triggers even if coll does not match', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedDatabases: ['prod'], protectedCollections: ['users'] },
      'prod',
      "db.collection('logs').deleteOne({})"
    );
    expect(result).toContain('deleteOne');
  });

  it('uses OR logic — coll match triggers even if db does not match', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedDatabases: ['prod'], protectedCollections: ['users'] },
      'staging',
      "db.collection('users').deleteOne({})"
    );
    expect(result).toContain('deleteOne');
  });

  it('returns empty for read-only query on protected db', () => {
    const result = checkWriteProtection(
      { enabled: true, protectedDatabases: ['production'] },
      'production',
      "db.collection('x').find({})"
    );
    expect(result).toHaveLength(0);
  });
});

describe('isProtectedTarget', () => {
  it('returns false when protection is disabled or absent', () => {
    expect(isProtectedTarget({ enabled: false }, 'mydb', 'orders')).toBe(false);
    expect(isProtectedTarget(undefined, 'mydb', 'orders')).toBe(false);
  });

  it('protects everything when no specific dbs/colls configured', () => {
    expect(isProtectedTarget({ enabled: true }, 'anydb', 'anything')).toBe(true);
    expect(isProtectedTarget({ enabled: true }, 'anydb')).toBe(true);
  });

  it('protects when the database matches', () => {
    const wp = { enabled: true, protectedDatabases: ['production'] };
    expect(isProtectedTarget(wp, 'production', 'orders')).toBe(true);
    expect(isProtectedTarget(wp, 'production')).toBe(true);
  });

  it('does not protect an unlisted database', () => {
    const wp = { enabled: true, protectedDatabases: ['production'] };
    expect(isProtectedTarget(wp, 'staging', 'orders')).toBe(false);
  });

  it('protects when the collection matches, whatever the database', () => {
    const wp = { enabled: true, protectedCollections: ['orders'] };
    expect(isProtectedTarget(wp, 'staging', 'orders')).toBe(true);
    expect(isProtectedTarget(wp, 'staging', 'logs')).toBe(false);
  });

  it('uses OR logic — a collection match triggers on an unprotected database', () => {
    const wp = { enabled: true, protectedDatabases: ['prod'], protectedCollections: ['users'] };
    expect(isProtectedTarget(wp, 'staging', 'users')).toBe(true);
  });

  /**
   * The fail-safe arm. A whole-database action destroys every collection in it, and
   * `protectedCollections` is a connection-wide list of bare names with no database
   * qualifier — so it cannot be shown that this database holds none of them.
   */
  it('protects a whole-database action whenever any collection filter is set', () => {
    const wp = { enabled: true, protectedCollections: ['orders'] };
    expect(isProtectedTarget(wp, 'unrelated')).toBe(true);
    // The same target named with its collection is answered narrowly.
    expect(isProtectedTarget(wp, 'unrelated', 'logs')).toBe(false);
  });

  it('does not protect a whole-database action when only other databases are listed', () => {
    const wp = { enabled: true, protectedDatabases: ['production'] };
    expect(isProtectedTarget(wp, 'scratch')).toBe(false);
  });
});

describe('protectsMore', () => {
  const on = (dbs: string[] = [], colls: string[] = []) => ({
    enabled: true,
    protectedDatabases: dbs,
    protectedCollections: colls
  });

  it('is true when protection turns on', () => {
    expect(protectsMore(undefined, on())).toBe(true);
    expect(protectsMore({ enabled: false }, on(['shop']))).toBe(true);
  });

  it('is true when it widens to everything, or adds a database or a collection', () => {
    expect(protectsMore(on(['shop']), on())).toBe(true);
    expect(protectsMore(on(['shop']), on(['shop', 'crm']))).toBe(true);
    expect(protectsMore(on([], ['orders']), on([], ['orders', 'users']))).toBe(true);
    expect(protectsMore(on([], ['orders']), on(['shop'], ['orders']))).toBe(true);
  });

  it('is false when it turns off, narrows or stays the same', () => {
    expect(protectsMore(on(), { enabled: false })).toBe(false);
    expect(protectsMore(on(['shop']), { enabled: false, protectedDatabases: ['crm'] })).toBe(false);
    expect(protectsMore(on(), undefined)).toBe(false);
    expect(protectsMore(on(), on(['shop']))).toBe(false);
    expect(protectsMore(on(['shop', 'crm']), on(['shop']))).toBe(false);
    expect(protectsMore(on(['shop'], ['orders']), on([], ['orders']))).toBe(false);
    expect(protectsMore(on(['shop']), on(['shop']))).toBe(false);
    expect(protectsMore(undefined, undefined)).toBe(false);
    expect(protectsMore(on(), on())).toBe(false);
  });
});
