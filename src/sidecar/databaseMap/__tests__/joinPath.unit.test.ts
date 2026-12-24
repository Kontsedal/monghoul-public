import { describe, expect, it } from 'bun:test';
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import {
  clickhouseJoin,
  findJoinPath,
  joinPathSql,
  joinPipeline,
  joinPipelineText
} from '@sidecar/databaseMap/joinPath';
import { AWKWARD_NAMES, runShellCode } from '@tests/helpers/app/generatedCode';

const rel = (id: string, from: string, to: string): DatabaseMapRelationship => {
  const [sc = '', ...sp] = from.split('.');
  const [tc = '', ...tp] = to.split('.');
  return {
    id,
    source: { collection: sc, path: sp.join('.') },
    target: { collection: tc, path: tp.join('.') },
    tier: 'verified',
    score: 90,
    evidence: null,
    verdict: null,
    origin: 'scan',
    updatedAt: 'x'
  };
};

const RELS = [
  rel('r1', 'orders.customerId', 'customers._id'),
  rel('r2', 'customers.regionId', 'regions._id'),
  rel('r3', 'payments.orderId', 'orders._id'),
  rel('r4', 'categories.parentId', 'categories._id')
];

describe('findJoinPath', () => {
  it('walks references forward, hop by hop', () => {
    const path = findJoinPath(RELS, 'orders', 'regions', 3);
    expect(path?.map((s) => [s.relationship.id, s.direction])).toEqual([
      ['r1', 'forward'],
      ['r2', 'forward']
    ]);
  });

  it('walks a reference back, and finds nothing past the hop limit', () => {
    const path = findJoinPath(RELS, 'customers', 'payments', 3);
    expect(path?.map((s) => [s.relationship.id, s.direction])).toEqual([
      ['r1', 'reverse'],
      ['r3', 'reverse']
    ]);
    expect(findJoinPath(RELS, 'payments', 'regions', 2)).toBeNull();
    expect(findJoinPath(RELS, 'orders', 'categories', 4)).toBeNull();
  });
});

describe('the pipeline', () => {
  it('reads each hop from the document the hop before joined', () => {
    const path = findJoinPath(RELS, 'payments', 'regions', 3) ?? [];
    expect(joinPipeline(path)).toEqual([
      { from: 'orders', localField: 'orderId', foreignField: '_id', as: 'order' },
      { from: 'customers', localField: 'order.customerId', foreignField: '_id', as: 'customer' },
      { from: 'regions', localField: 'customer.regionId', foreignField: '_id', as: 'region' }
    ]);
  });

  it('joins the referencing documents for a reverse hop', () => {
    const path = findJoinPath(RELS, 'customers', 'orders', 1) ?? [];
    expect(joinPipelineText('customers', path)).toBe(
      "db.getCollection('customers').aggregate([\n  { $lookup: { from: 'orders', localField: '_id', foreignField: 'customerId', as: 'orders' } }\n])"
    );
  });
});

describe('joinPathSql', () => {
  const line = (
    id: string,
    source: [string, string[]],
    target: [string, string[]]
  ): DatabaseMapRelationship => ({
    ...rel(id, `${source[0]}.${source[1][0]}`, `${target[0]}.${target[1][0]}`),
    source: { collection: source[0], path: source[1][0]!, columns: source[1] },
    target: { collection: target[0], path: target[1][0]!, columns: target[1] },
    origin: 'catalog'
  });
  const LINES = [
    line('k1', ['sales.orders', ['customer_id', 'region']], ['sales.customers', ['id', 'region']]),
    line('k2', ['sales.order_items', ['order_id']], ['sales.orders', ['id']]),
    line('k3', ['"Reporting".lines', ['Order Id']], ['sales.order_items', ['order_id']])
  ];

  it('joins each hop on every column pair, forward and back, quoted, with a limit', () => {
    const steps = findJoinPath(LINES, 'sales.customers', 'sales.order_items', 3)!;
    expect(joinPathSql('sales.customers', steps)).toBe(
      [
        'SELECT *',
        'FROM "sales"."customers" AS t0',
        'JOIN "sales"."orders" AS t1 ON t0."id" = t1."customer_id" AND t0."region" = t1."region"',
        'JOIN "sales"."order_items" AS t2 ON t1."id" = t2."order_id"',
        'LIMIT 100'
      ].join('\n')
    );
    const quoted = findJoinPath(LINES, '"Reporting".lines', 'sales.order_items', 1)!;
    expect(joinPathSql('"Reporting".lines', quoted, 5)).toBe(
      [
        'SELECT *',
        'FROM "Reporting"."lines" AS t0',
        'JOIN "sales"."order_items" AS t1 ON t0."Order Id" = t1."order_id"',
        'LIMIT 5'
      ].join('\n')
    );
  });

  it('no SQL for a name that is not a node key', () => {
    expect(joinPathSql('orders', [])).toBeNull();
    expect(joinPathSql('sales.orders', [])).toBe(
      'SELECT *\nFROM "sales"."orders" AS t0\nLIMIT 100'
    );
  });
});

describe("joinPathSql in ClickHouse's dialect", () => {
  const line = (id: string, source: [string, string], target: [string, string]) => ({
    ...rel(id, `${source[0]}.${source[1]}`, `${target[0]}.${target[1]}`),
    source: { collection: source[0], path: source[1], columns: [source[1]] },
    target: { collection: target[0], path: target[1], columns: [target[1]] }
  });

  it("names each table in the map's database with backticks, and quotes each column", () => {
    const LINES = [
      line('l1', ['events', 'user_id'], ['users', 'id']),
      line('l2', ['odd table', 'key`col'], ['events', 'kind'])
    ];
    const steps = findJoinPath(LINES, 'users', 'odd table', 2)!;
    expect(joinPathSql('users', steps, 10, clickhouseJoin('my db'))).toBe(
      [
        'SELECT *',
        'FROM `my db`.`users` AS t0',
        'JOIN `my db`.`events` AS t1 ON t0.`id` = t1.`user_id`',
        'JOIN `my db`.`odd table` AS t2 ON t1.`kind` = t2.`key\\`col`',
        'LIMIT 10'
      ].join('\n')
    );
  });
});

describe('joinPipelineText, evaluated', () => {
  it('names every collection and field as it is, whatever it holds', () => {
    for (const name of AWKWARD_NAMES) {
      const r: DatabaseMapRelationship = {
        ...rel('n', 'a.b', 'c._id'),
        source: { collection: name, path: name },
        target: { collection: `${name}2`, path: name }
      };
      const run = runShellCode(
        joinPipelineText(name, [
          { relationship: r, from: name, to: `${name}2`, direction: 'forward' }
        ])
      );
      expect(run.collections).toEqual([name]);
      const [stage] = (run.calls[0]?.[0] ?? []) as { $lookup: Record<string, string> }[];
      expect(stage?.$lookup).toMatchObject({
        from: `${name}2`,
        localField: name,
        foreignField: name
      });
    }
  });
});
