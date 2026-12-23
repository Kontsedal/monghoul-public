import {
  byRiskDescending,
  classifyMongoRole,
  highestRisk
} from '@renderer/features/userManagement/roleRisk';
import type { MongoPrivilege } from '@shared/types';
import { describe, expect, it } from 'vitest';

const on = (db: string) => (role: string) => ({ role, db });
const onShop = on('shop');
const onAdmin = on('admin');

const priv = (actions: string[], resource: MongoPrivilege['resource']): MongoPrivilege => ({
  resource,
  actions
});

describe('classifyMongoRole — built-in roles', () => {
  /**
   * The table this screen exists for. Every MongoDB built-in role is listed, because a role
   * missing from the classifier silently falls through to `unknown` and draws a neutral chip —
   * which looks deliberate and says nothing. Enumerating them here is what turns a forgotten
   * role into a red test rather than a grey badge.
   */
  it.each([
    ['read', 'read'],
    ['readAnyDatabase', 'read'],
    ['clusterMonitor', 'read'],
    ['backup', 'read'],
    ['readWrite', 'write'],
    ['readWriteAnyDatabase', 'write'],
    ['restore', 'write'],
    ['dbAdmin', 'write'],
    ['dbAdminAnyDatabase', 'write'],
    ['root', 'admin'],
    ['__system', 'admin'],
    ['dbOwner', 'admin'],
    ['userAdmin', 'admin'],
    ['userAdminAnyDatabase', 'admin'],
    ['clusterAdmin', 'admin'],
    ['clusterManager', 'admin'],
    ['hostManager', 'admin'],
    ['enableSharding', 'admin']
  ])('grades %s as %s', (role, expected) => {
    expect(classifyMongoRole(onAdmin(role)).risk).toBe(expected);
  });

  /** The three the review named as indistinguishable, now each in a different tier. */
  it('separates the roles that used to share one colour', () => {
    expect(classifyMongoRole(onShop('read')).risk).toBe('read');
    expect(classifyMongoRole(onShop('readWrite')).risk).toBe('write');
    expect(classifyMongoRole(onAdmin('restore')).risk).toBe('write');
    expect(classifyMongoRole(onAdmin('backup')).risk).toBe('read');
    expect(classifyMongoRole(onAdmin('root')).risk).toBe('admin');
  });
});

describe('classifyMongoRole — reach', () => {
  it('flags the AnyDatabase family and the cluster roles', () => {
    for (const role of ['readAnyDatabase', 'readWriteAnyDatabase', 'userAdminAnyDatabase']) {
      expect(classifyMongoRole(onAdmin(role)).allDatabases).toBe(true);
    }
    for (const role of ['root', '__system', 'backup', 'restore', 'clusterAdmin']) {
      expect(classifyMongoRole(onAdmin(role)).allDatabases).toBe(true);
    }
  });

  /**
   * The trap. Reading the QUALIFIER as the signal would call `read@admin` deployment-wide (it is
   * read on one database that happens to be named admin) and would still be wrong about
   * `readAnyDatabase`, whose reach comes from the role, not the database it lives on.
   */
  it('does not treat a role qualified by the admin database as deployment-wide', () => {
    expect(classifyMongoRole(onAdmin('read')).allDatabases).toBe(false);
    expect(classifyMongoRole(onAdmin('readWrite')).allDatabases).toBe(false);
    expect(classifyMongoRole(onAdmin('dbAdmin')).allDatabases).toBe(false);
  });

  it('says so in the summary, in words', () => {
    expect(classifyMongoRole(onAdmin('backup')).summary).toContain('every database');
    expect(classifyMongoRole(onShop('read')).summary).not.toContain('every database');
  });
});

describe('classifyMongoRole — custom roles', () => {
  /**
   * The one wrong answer this function must not give. `MongoRole.privileges` is only populated by
   * the `showPrivileges` form, so a custom role in the table has none — and calling that `read`
   * would tell a user a role they cannot see the grants of is harmless.
   */
  it('stays unknown while privileges have not loaded', () => {
    const a = classifyMongoRole(onShop('appDeploy'));
    expect(a.risk).toBe('unknown');
    expect(a.summary).toContain('not loaded');

    // An EMPTY array is the same situation, not evidence of no privileges.
    expect(classifyMongoRole(onShop('appDeploy'), []).risk).toBe('unknown');
  });

  it('reads a custom role off its loaded actions', () => {
    const readOnly = [priv(['find', 'listCollections'], { db: 'shop', collection: '' })];
    expect(classifyMongoRole(onShop('reporting'), readOnly).risk).toBe('read');

    const writes = [priv(['find', 'insert'], { db: 'shop', collection: 'orders' })];
    expect(classifyMongoRole(onShop('ingest'), writes).risk).toBe('write');

    const grants = [priv(['find', 'grantRole'], { db: 'shop', collection: '' })];
    expect(classifyMongoRole(onShop('onboarder'), grants).risk).toBe('admin');
  });

  /** The widest action decides, wherever it sits in the list. */
  it('takes the loudest action rather than the first', () => {
    const buried = [
      priv(['find'], { db: 'shop', collection: 'a' }),
      priv(['insert'], { db: 'shop', collection: 'b' }),
      priv(['createUser'], { db: 'shop', collection: '' })
    ];
    expect(classifyMongoRole(onShop('mixed'), buried).risk).toBe('admin');

    const noAdmin = [
      priv(['find'], { db: 'shop', collection: 'a' }),
      priv(['dropCollection'], { db: 'shop', collection: 'b' })
    ];
    expect(classifyMongoRole(onShop('cleaner'), noAdmin).risk).toBe('write');
  });

  /**
   * MongoDB spells "every database" as an empty `db`, so a grant that looks like it names
   * nothing in fact names everything — and `anyResource` and `cluster` are the other two arms.
   */
  it('reads reach from the resource, including the empty-db form', () => {
    expect(
      classifyMongoRole(onAdmin('auditor'), [priv(['find'], { db: '', collection: '' })])
        .allDatabases
    ).toBe(true);
    expect(
      classifyMongoRole(onAdmin('anything'), [priv(['find'], { anyResource: true })]).allDatabases
    ).toBe(true);
    expect(
      classifyMongoRole(onAdmin('watcher'), [priv(['serverStatus'], { cluster: true })])
        .allDatabases
    ).toBe(true);
    expect(
      classifyMongoRole(onShop('scoped'), [priv(['find'], { db: 'shop', collection: '' })])
        .allDatabases
    ).toBe(false);
  });
});

describe('byRiskDescending', () => {
  /**
   * The users table prints four chips and rolls the rest into `+N`, so it sorts by risk first: a
   * slice in the server's order would hide a `root` grant in fifth place on the screen whose job is
   * to show it.
   */
  it('brings a buried admin grant into the first four', () => {
    const roles = [onShop('read'), onShop('read'), onShop('read'), onShop('read'), onAdmin('root')];
    const ranked = byRiskDescending(roles);
    expect(ranked.slice(0, 4).some((r) => r.role === 'root')).toBe(true);
    expect(ranked[0]?.role).toBe('root');
  });

  it('orders admin over write over unknown over read', () => {
    const ranked = byRiskDescending([
      onShop('read'),
      onShop('someCustomRole'),
      onAdmin('root'),
      onShop('readWrite')
    ]);
    expect(ranked.map((r) => r.role)).toEqual(['root', 'readWrite', 'someCustomRole', 'read']);
  });

  it('is stable among roles of equal risk, and does not mutate its input', () => {
    const roles = [onShop('read'), on('analytics')('read'), on('logs')('read')];
    const before = roles.map((r) => r.db);
    expect(byRiskDescending(roles).map((r) => r.db)).toEqual(before);
    expect(roles.map((r) => r.db)).toEqual(before);
  });
});

describe('highestRisk', () => {
  it('reports the loudest role in a hidden set', () => {
    expect(highestRisk([onShop('read'), onAdmin('restore')])).toBe('write');
    expect(highestRisk([onShop('read'), onAdmin('userAdmin')])).toBe('admin');
    expect(highestRisk([onShop('read'), on('analytics')('read')])).toBe('read');
  });

  it('falls back to read for an empty set rather than claiming danger', () => {
    expect(highestRisk([])).toBe('read');
  });
});
