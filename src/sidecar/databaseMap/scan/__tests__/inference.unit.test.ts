import { describe, expect, it } from 'bun:test';
import type { RelationshipEvidence } from '@shared/databaseMap/databaseMap';
import { scoreRelationship, shortOfVerified } from '@shared/databaseMap/databaseMapScoring';
import { displayType, flattenSchema } from '@sidecar/databaseMap/mapFields';
import { nameCandidates, singular, stemOf } from '@sidecar/databaseMap/nameMatching';
import {
  buildCandidates,
  type Candidate,
  type CollectionInfo,
  dominantReferenceType,
  fieldsGap,
  limitPaths
} from '@sidecar/databaseMap/scan/candidates';
import {
  indexLookups,
  lookupsInCode,
  lookupsInPipeline
} from '@sidecar/databaseMap/scan/lookupUsage';
import {
  type CheckOutcome,
  checkCandidate,
  probeRivals
} from '@sidecar/databaseMap/scan/scanChecks';
import { collectValueSample } from '@sidecar/providers/mongodb/schema/schemaSampling';
import { DBRef, ObjectId } from 'mongodb';

const evidence = (over: Partial<RelationshipEvidence> = {}): RelationshipEvidence => ({
  rivals: [],
  rivalsChecked: 0,
  nameMatch: 'exact',
  sourceTypes: { ObjectId: 32 },
  queryUses: 0,
  querySources: [],
  dbRef: false,
  presence: { documents: 100, sampled: 100 },
  values: { tested: 32, matched: 32, valueType: 'ObjectId', checkedAt: '2026-09-29T00:00:00Z' },
  ...over
});

describe('name matching', () => {
  it('reads the stem and the target field off a reference suffix', () => {
    expect(stemOf('customerId')).toEqual({ stem: 'customer', targetPath: '_id' });
    expect(stemOf('items.productId')).toEqual({ stem: 'product', targetPath: '_id' });
    expect(stemOf('category_ids')).toEqual({ stem: 'category', targetPath: '_id' });
    expect(stemOf('couponCode')).toEqual({ stem: 'coupon', targetPath: 'code' });
    expect(stemOf('status')).toBeNull();
    expect(stemOf('_id')).toBeNull();
  });

  it('singularizes the collection names people use', () => {
    expect(singular('categories')).toBe('category');
    expect(singular('addresses')).toBe('address');
    expect(singular('people')).toBe('person');
    expect(singular('status')).toBe('statu');
    expect(singular('glass')).toBe('glass');
  });

  it('matches exact, partial and self', () => {
    const names = ['customers', 'accounts', 'categories', 'coupons'];
    expect(nameCandidates('orders', 'customerId', names)).toEqual([
      { collection: 'customers', match: 'exact', targetPath: '_id' }
    ]);
    expect(nameCandidates('invoices', 'billingAccountId', names)).toEqual([
      { collection: 'accounts', match: 'partial', targetPath: '_id' }
    ]);
    expect(nameCandidates('categories', 'parentId', names)[0]).toEqual({
      collection: 'categories',
      match: 'self',
      targetPath: '_id'
    });
    expect(nameCandidates('sessions', 'userId', names)).toEqual([]);
  });

  it('names an embedded reference by the key above its id', () => {
    expect(stemOf('customer._id')).toEqual({ stem: 'customer', targetPath: '_id' });
    expect(stemOf('order.author.id')).toEqual({ stem: 'author', targetPath: '_id' });
    expect(stemOf('lines.product.sku')).toEqual({ stem: 'product', targetPath: 'sku' });
    // A top-level `_id`, `id` or `code` is the document's own field, not a reference.
    expect(stemOf('id')).toBeNull();
    expect(stemOf('code')).toBeNull();

    const names = ['customers', 'authors', 'categories'];
    expect(nameCandidates('orders', 'customer._id', names)).toEqual([
      { collection: 'customers', match: 'exact', targetPath: '_id' }
    ]);
    // `parent._id` is `parentId` embedded, and an embedded tree's `ancestors._id` too.
    expect(nameCandidates('categories', 'parent._id', names)).toEqual([
      { collection: 'categories', match: 'self', targetPath: '_id' }
    ]);
    expect(nameCandidates('categories', 'ancestors._id', names)[0]?.match).toBe('self');
  });
});

describe('the $lookup miner', () => {
  it('finds a literal $lookup and the collection it runs on', () => {
    const code = `db.orders.aggregate([
      { $match: { status: 'paid' } },
      { $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'c' } }
    ])`;
    expect(lookupsInCode(code, 'Paid orders')).toEqual([
      {
        source: 'orders',
        localField: 'customerId',
        from: 'customers',
        foreignField: '_id',
        where: 'Paid orders'
      }
    ]);
  });

  it('reads getCollection and quoted keys, and leaves out a $lookup with a sub-pipeline', () => {
    const code = `db.getCollection("orders").aggregate([
      { "$lookup": { "from": "coupons", "localField": "couponCode", "foreignField": "code", "as": "x" } },
      { $lookup: { from: 'items', let: { id: '$_id' }, pipeline: [], as: 'y' } }
    ])`;
    const uses = lookupsInCode(code, 'history');
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ source: 'orders', from: 'coupons', foreignField: 'code' });
  });

  it('reads a view pipeline, which arrives as data', () => {
    const pipeline = [
      { $lookup: { from: 'products', localField: 'productId', foreignField: '_id', as: 'p' } }
    ];
    expect(lookupsInPipeline('reviews', pipeline, 'view reviewsWithProducts')).toHaveLength(1);
    expect(lookupsInPipeline('reviews', 'not a pipeline', 'view x')).toEqual([]);
  });

  it('indexes one use per place', () => {
    const use = { source: 'o', localField: 'c', from: 'cs', foreignField: '_id', where: 'a' };
    const index = indexLookups([use, use, { ...use, where: 'b' }]);
    expect([...index.values()]).toEqual([['a', 'b']]);
  });
});

describe('candidate generation', () => {
  const info = (name: string, over: Partial<CollectionInfo> = {}): CollectionInfo => ({
    name,
    kind: 'collection',
    fieldTypes: new Map([['_id', 'ObjectId']]),
    indexes: [{ keys: { _id: 1 }, unique: true }],
    ...over
  });

  it('proposes a name match, and a values-only probe for an unnamed ObjectId field', () => {
    const docs = Array.from({ length: 5 }, () => ({
      _id: new ObjectId(),
      customerId: new ObjectId(),
      userId: new ObjectId(),
      total: 5
    }));
    const samples = collectValueSample(docs);
    const candidates = buildCandidates('orders', samples, {
      collections: [info('orders'), info('customers'), info('sessions')],
      lookups: new Map()
    });
    const byPath = (path: string) => candidates.filter((c) => c.sourcePath === path);
    expect(byPath('customerId').map((c) => [c.target, c.nameMatch, c.valueOnly])).toEqual([
      ['customers', 'exact', false]
    ]);
    // Values alone: every collection whose _id could hold an ObjectId, the source included.
    expect(
      byPath('userId')
        .map((c) => c.target)
        .sort()
    ).toEqual(['customers', 'orders', 'sessions']);
    expect(byPath('userId').every((c) => c.valueOnly)).toBe(true);
    expect(byPath('total')).toEqual([]);
  });

  it('proposes an embedded reference by its parent key', () => {
    const docs = Array.from({ length: 5 }, () => ({
      _id: new ObjectId(),
      customer: { _id: new ObjectId(), name: 'Lena' }
    }));
    const candidates = buildCandidates('orders', collectValueSample(docs), {
      collections: [info('orders'), info('customers')],
      lookups: new Map()
    });
    expect(candidates.map((c) => [c.sourcePath, c.target, c.nameMatch, c.valueOnly])).toEqual([
      ['customer._id', 'customers', 'exact', false]
    ]);
  });

  it('never probes an integer or a string by values alone', () => {
    const samples = collectValueSample([{ ownerKey: 'x1' }, { ownerKey: 'x2' }, { n: 1 }]);
    expect(
      buildCandidates('orders', samples, { collections: [info('owners')], lookups: new Map() })
    ).toEqual([]);
  });

  it('points a key suffix at a unique field only', () => {
    const samples = collectValueSample([{ couponCode: 'SUMMER10' }]);
    const without = buildCandidates('orders', samples, {
      collections: [info('coupons')],
      lookups: new Map()
    });
    expect(without).toEqual([]);
    const withUnique = buildCandidates('orders', samples, {
      collections: [
        info('coupons', {
          indexes: [
            { keys: { _id: 1 }, unique: true },
            { keys: { code: 1 }, unique: true }
          ]
        })
      ],
      lookups: new Map()
    });
    expect(withUnique.map((c) => `${c.target}.${c.targetPath}`)).toEqual(['coupons.code']);
  });

  it("proposes a DBRef's collection with its ids, and none that the database does not hold", () => {
    const docs = Array.from({ length: 4 }, (_, i) => ({
      _id: new ObjectId(),
      owner: new DBRef(i < 3 ? 'accounts' : 'archived', new ObjectId())
    }));
    const candidates = buildCandidates('orders', collectValueSample(docs), {
      collections: [info('orders'), info('accounts')],
      lookups: new Map()
    });
    expect(
      candidates.map((c) => [c.sourcePath, c.target, c.targetPath, c.dbRef, c.valueType])
    ).toEqual([['owner', 'accounts', '_id', true, 'ObjectId']]);
  });

  it('proposes the two fields a saved $lookup joins, even with no unique index, and names where', () => {
    const samples = collectValueSample([{ couponCode: 'SUMMER10' }, { couponCode: 'WINTER5' }]);
    const lookups = indexLookups([
      ...lookupsInCode(
        `db.orders.aggregate([{ $lookup: { from: 'coupons', localField: 'couponCode', foreignField: 'code', as: 'c' } }])`,
        'Coupons used'
      ),
      // Another source collection and a collection the database does not hold propose nothing.
      {
        source: 'carts',
        localField: 'couponCode',
        from: 'coupons',
        foreignField: 'code',
        where: 'x'
      },
      { source: 'orders', localField: 'couponCode', from: 'gone', foreignField: 'code', where: 'y' }
    ]);
    const candidates = buildCandidates('orders', samples, {
      collections: [info('orders'), info('coupons')],
      lookups
    });
    expect(
      candidates.map((c) => [c.target, c.targetPath, c.nameMatch, c.querySources, c.valueOnly])
    ).toEqual([['coupons', 'code', 'exact', ['Coupons used'], false]]);
  });

  it('keeps one candidate for a field its name and a $lookup both name, with both reasons', () => {
    const docs = Array.from({ length: 3 }, () => ({
      _id: new ObjectId(),
      customerId: new ObjectId()
    }));
    const use = {
      source: 'orders',
      localField: 'customerId',
      from: 'customers',
      foreignField: '_id'
    };
    const candidates = buildCandidates('orders', collectValueSample(docs), {
      collections: [info('orders'), info('customers')],
      lookups: indexLookups([
        { ...use, where: 'Paid orders' },
        { ...use, where: 'view paidOrders' }
      ])
    });
    expect(
      candidates.map((c) => [c.target, c.nameMatch, c.querySources, c.valueOnly, c.dbRef])
    ).toEqual([['customers', 'exact', ['Paid orders', 'view paidOrders'], false, false]]);
  });

  it('adds the GridFS convention without sampling the chunks', () => {
    const candidates = buildCandidates('fs.chunks', [], {
      collections: [info('fs.chunks'), info('fs.files')],
      lookups: new Map()
    });
    expect(candidates.map((c) => [c.sourcePath, c.target, c.gridFs])).toEqual([
      ['files_id', 'fs.files', true]
    ]);
  });

  it('reads the dominant reference type of a mixed field', () => {
    const [sample] = collectValueSample([
      { orderId: new ObjectId() },
      { orderId: new ObjectId() },
      { orderId: 'abc' }
    ]);
    expect(sample && dominantReferenceType(sample)).toBe('ObjectId');
  });
});

describe('scoring and tiers', () => {
  it('verifies a named, indexed, fully matched ObjectId reference', () => {
    const result = scoreRelationship({
      evidence: evidence({ sourceIndexed: true, queryUses: 2, querySources: ['a', 'b'] }),
      targetPath: '_id',
      valueType: 'ObjectId'
    });
    expect(result.tier).toBe('verified');
    expect(result.score).toBeGreaterThanOrEqual(90);
  });

  it('keeps a values-only reference at Likely, whatever the values say', () => {
    const e = evidence({ nameMatch: 'none' });
    const result = scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' });
    expect(result.tier).toBe('likely');
    expect(shortOfVerified(e, '_id', result.score)).toBe('values-alone');
  });

  it('never verifies integers or short strings by matching values alone', () => {
    for (const valueType of ['number', 'string']) {
      const e = evidence({
        nameMatch: 'none',
        sourceTypes: { [valueType]: 32 },
        values: { tested: 32, matched: 32, valueType, checkedAt: 'x' }
      });
      expect(scoreRelationship({ evidence: e, targetPath: '_id', valueType }).tier).not.toBe(
        'verified'
      );
    }
  });

  it('needs 20 values to verify', () => {
    const e = evidence({
      values: { tested: 7, matched: 7, valueType: 'ObjectId', checkedAt: 'x' }
    });
    const result = scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' });
    expect(result.tier).toBe('likely');
    expect(shortOfVerified(e, '_id', result.score)).toBe('too-few-values');
  });

  it('takes the clear lead away when a rival holds the values too', () => {
    const e = evidence({ rivals: ['customers_archive'] });
    expect(
      scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' }).tier
    ).not.toBe('verified');
  });

  it('rejects a check that found almost nothing, unless a $lookup names it', () => {
    const miss = evidence({
      values: { tested: 32, matched: 2, valueType: 'ObjectId', checkedAt: 'x' }
    });
    expect(
      scoreRelationship({ evidence: miss, targetPath: '_id', valueType: 'ObjectId' }).tier
    ).toBeNull();
    const joined = { ...miss, queryUses: 1, querySources: ['q'] };
    expect(
      scoreRelationship({ evidence: joined, targetPath: '_id', valueType: 'ObjectId' }).tier
    ).toBe('possible');
  });

  it('calls an unchecked, exactly named ObjectId field Likely, and an unchecked string Possible at most', () => {
    const unchecked = { ...evidence(), values: undefined, valuesUnknown: 'timeout' as const };
    expect(
      scoreRelationship({ evidence: unchecked, targetPath: '_id', valueType: 'ObjectId' }).tier
    ).toBe('likely');
    const text = { ...unchecked, sourceTypes: { string: 10 } };
    expect(
      scoreRelationship({ evidence: text, targetPath: '_id', valueType: 'string' }).tier
    ).not.toBe('likely');
  });

  it('marks down a field with values of another type', () => {
    const clean = scoreRelationship({
      evidence: evidence(),
      targetPath: '_id',
      valueType: 'ObjectId'
    });
    const mixed = scoreRelationship({
      evidence: evidence({ sourceTypes: { ObjectId: 16, string: 16 } }),
      targetPath: '_id',
      valueType: 'ObjectId'
    });
    expect(mixed.score).toBeLessThan(clean.score);
  });

  it('covers a target smaller than 20 documents by looking every one up', () => {
    const e = evidence({
      targetDocuments: 10,
      values: { tested: 10, matched: 10, valueType: 'ObjectId', checkedAt: 'x' }
    });
    expect(scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' }).tier).toBe(
      'verified'
    );
  });

  it('does not count a null parent as a value of another type', () => {
    const e = evidence({
      nameMatch: 'self',
      sourceTypes: { ObjectId: 29, null: 1 },
      sourceIndexed: true
    });
    const clean = evidence({
      nameMatch: 'self',
      sourceTypes: { ObjectId: 29 },
      sourceIndexed: true
    });
    expect(scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' }).score).toBe(
      scoreRelationship({ evidence: clean, targetPath: '_id', valueType: 'ObjectId' }).score
    );
  });

  it('verifies the GridFS convention by rule', () => {
    const e = { ...evidence(), rule: 'gridfs' as const, values: undefined };
    expect(scoreRelationship({ evidence: e, targetPath: '_id', valueType: 'ObjectId' })).toEqual({
      score: 100,
      tier: 'verified'
    });
  });
});

describe('the map fields', () => {
  it('prints one type word per field', () => {
    expect(displayType(['ObjectId'])).toBe('ObjectId');
    expect(displayType(['null', 'string'])).toBe('string');
    expect(displayType(['Decimal128', 'string'])).toBe('mixed');
    expect(displayType(['array<object>'])).toBe('object[]');
    expect(displayType(['array<string|number>'])).toBe('mixed[]');
  });

  it('flattens nested fields under their parent and marks optional ones', () => {
    const fields = flattenSchema({
      sampleSize: 10,
      analyzedAt: 'x',
      fields: [
        { name: '_id', types: ['ObjectId'], count: 10 },
        {
          name: 'items',
          types: ['array<object>'],
          count: 10,
          nested: [{ name: 'productId', types: ['ObjectId'], count: 10 }]
        },
        { name: 'note', types: ['string'], count: 3 }
      ]
    });
    expect(fields).toEqual([
      { path: '_id', depth: 0, type: 'ObjectId', optional: false },
      { path: 'items', depth: 0, type: 'object[]', optional: false },
      { path: 'items.productId', depth: 1, type: 'ObjectId', optional: false },
      { path: 'note', depth: 0, type: 'string', optional: true }
    ]);
  });
});

describe('the fields a scan checks', () => {
  const candidate = (sourcePath: string, over: Partial<Candidate> = {}): Candidate => ({
    sourcePath,
    target: 'x',
    targetPath: '_id',
    nameMatch: 'none',
    querySources: [],
    dbRef: false,
    valueOnly: true,
    gridFs: false,
    values: [],
    valueType: 'ObjectId',
    sample: null,
    ...over
  });
  const named = { nameMatch: 'exact', valueOnly: false } as const;

  it('checks the likeliest references first, in the sample order within a rank', () => {
    const list = [
      candidate('a'),
      candidate('b', { nameMatch: 'partial', valueOnly: false }),
      candidate('a', { target: 'y' }),
      candidate('c', named),
      candidate('d', { dbRef: true, valueOnly: false }),
      candidate('e', named)
    ];
    const all = limitPaths(list, 10);
    expect([...new Set(all.candidates.map((c) => c.sourcePath))]).toEqual([
      'd',
      'c',
      'e',
      'b',
      'a'
    ]);
    expect(all).toMatchObject({ paths: 5, checked: 5 });

    const two = limitPaths(list, 2);
    expect(two.candidates.map((c) => c.sourcePath)).toEqual(['d', 'c']);
    expect(two).toMatchObject({ paths: 5, checked: 2 });
  });

  it('ranks a path by its best candidate, and keeps every candidate of a kept path', () => {
    const list = [
      candidate('a'),
      candidate('b', { nameMatch: 'partial', valueOnly: false }),
      candidate('a', { target: 'y', ...named })
    ];
    expect(limitPaths(list, 1).candidates.map((c) => [c.sourcePath, c.target])).toEqual([
      ['a', 'x'],
      ['a', 'y']
    ]);
  });

  it('reports a gap only when a field was left out, in counts', () => {
    expect(fieldsGap('events', { paths: 3, checked: 3 }, false)).toBeNull();
    expect(fieldsGap('events', { paths: 412, checked: 256 }, false)).toEqual({
      collection: 'events',
      kind: 'fields',
      message:
        'It has 412 fields that could be references, and the scan checked the 256 likeliest: a name, a DBRef or a $lookup first, then ObjectId and UUID fields.'
    });
    expect(fieldsGap('events', { paths: 3, checked: 3 }, true)?.message).toContain(
      'more than 2,048 different fields'
    );
  });
});

describe('rival probes', () => {
  const collection = (name: string, over: Partial<CollectionInfo> = {}): CollectionInfo => ({
    name,
    kind: 'collection',
    fieldTypes: new Map([['_id', 'ObjectId']]),
    ...over
  });
  const values = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
  const checked: CheckOutcome = {
    kind: 'checked',
    check: { tested: 4, matched: 4, valueType: 'ObjectId', checkedAt: '2026-09-30T00:00:00Z' }
  };
  const customerId: Candidate = {
    sourcePath: 'customerId',
    target: 'customers',
    targetPath: '_id',
    nameMatch: 'exact',
    querySources: [],
    dbRef: false,
    valueOnly: false,
    gridFs: false,
    values,
    valueType: 'ObjectId',
    sample: null
  };

  it('names a collection that holds the values too, and skips views and other id types', async () => {
    const asked: string[] = [];
    const rivals: string[] = [];
    let spent = 0;
    const probed = await probeRivals(
      customerId,
      checked,
      [
        collection('orders'),
        collection('customers'),
        collection('users'),
        collection('recent', { kind: 'view' }),
        collection('codes', { fieldTypes: new Map([['_id', 'string']]) })
      ],
      rivals,
      {
        runDistinct: async (target) => {
          asked.push(target);
          return { ok: true, value: target === 'users' ? values.slice(0, 2) : [] };
        },
        budget: { remaining: () => 2000 - spent, spend: (n) => (spent += n) },
        stopped: () => false
      }
    );
    expect(asked).toEqual(['orders', 'users']);
    expect(rivals).toEqual(['users']);
    expect(probed).toBe(2);
    expect(spent).toBe(8);
  });

  it('leaves half the scan budget to the checks', async () => {
    const probed = await probeRivals(customerId, checked, [collection('users')], [], {
      runDistinct: async () => ({ ok: true, value: [] }),
      budget: { remaining: () => 999, spend: () => {} },
      stopped: () => false
    });
    expect(probed).toBe(0);
  });
});

describe('the budget a check spends', () => {
  const values = Array.from({ length: 8 }, () => new ObjectId());
  const base: Candidate = {
    sourcePath: 'userId',
    target: 'customers',
    targetPath: '_id',
    nameMatch: 'none',
    querySources: [],
    dbRef: false,
    valueOnly: true,
    gridFs: false,
    values,
    valueType: 'ObjectId',
    sample: null
  };
  const check = (candidate: Candidate, remaining: number) => {
    const asked: number[] = [];
    return {
      asked,
      outcome: checkCandidate(candidate, undefined, {
        verify: true,
        runDistinct: async (_target, _path, probe) => {
          asked.push(probe.length);
          return { ok: true, value: [...probe] };
        },
        budget: { remaining: () => remaining, spend: () => {} },
        now: () => 0
      })
    };
  };

  it('probes a values-only candidate only while half the scan budget is left', async () => {
    const low = check(base, 999);
    expect(await low.outcome).toEqual({
      kind: 'unknown',
      reason: 'not-checked',
      outOfBudget: true
    });
    expect(low.asked).toEqual([]);

    const enough = check(base, 1000);
    expect((await enough.outcome).kind).toBe('checked');
    expect(enough.asked).toEqual([4, 8]);
  });

  it('does not drop a values-only candidate whose probe did not answer', async () => {
    const outcome = await checkCandidate(base, undefined, {
      verify: true,
      runDistinct: async () => ({ ok: false, kind: 'timeout', message: 'slow' }),
      budget: { remaining: () => 1000, spend: () => {} },
      now: () => 0
    });
    expect(outcome).toEqual({ kind: 'unknown', reason: 'timeout' });
  });

  it('says a named check the budget cannot pay for was left undone', async () => {
    const named = { ...base, nameMatch: 'exact', valueOnly: false } as const;
    expect(await check(named, 7).outcome).toEqual({
      kind: 'unknown',
      reason: 'not-checked',
      outOfBudget: true
    });
    expect((await check(named, 8).outcome).kind).toBe('checked');
  });
});
