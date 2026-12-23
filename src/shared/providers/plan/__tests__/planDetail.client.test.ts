/**
 * The step's key detail: the row shows it after the step's name in place of the "What it does"
 * column, one pure function for each engine over what the model already holds.
 */

import { planDetailOf } from '@shared/providers/plan/planDetail';
import { plainSqlCondition } from '@shared/providers/plan/planDetail.postgresql';
import type { PlanCondition, PlanNode } from '@shared/providers/plan/planModel';
import { describe, expect, it } from 'vitest';

const node = (kind: string, conditions: PlanCondition[], id = '0'): PlanNode =>
  ({
    id,
    kind,
    children: [],
    metrics: {},
    conditions,
    extras: [],
    approximate: false
  }) as PlanNode;
const c = (role: PlanCondition['role'], label: string, text: string): PlanCondition => ({
  role,
  label,
  text
});

describe('planDetailOf, PostgreSQL', () => {
  it("says a join's condition, a sort's keys, a group's keys and a scan's condition", () => {
    expect(
      planDetailOf(
        node('Hash Join', [c('join', 'Join condition', '(o.customer_id = c.id)')]),
        'postgresql'
      )
    ).toBe('o.customer_id = c.id');
    expect(
      planDetailOf(node('Sort', [c('sort', 'Sort key', 'o.placed_at DESC')]), 'postgresql')
    ).toBe('o.placed_at DESC');
    expect(
      planDetailOf(node('HashAggregate', [c('group', 'Group key', 'o.status')]), 'postgresql')
    ).toBe('o.status');
    expect(
      planDetailOf(
        node('Seq Scan', [c('filter', 'Filter', "((status)::text = 'paid'::text)")]),
        'postgresql'
      )
    ).toBe("status = 'paid'");
    expect(
      planDetailOf(
        node('Index Scan', [
          c('index', 'Index condition', '(customer_id = 42)'),
          c('filter', 'Filter', '(total > 10)')
        ]),
        'postgresql'
      )
    ).toBe('customer_id = 42');
  });

  it('says nothing when the plan has no such field, and nothing on a group row', () => {
    expect(planDetailOf(node('Limit', []), 'postgresql')).toBeUndefined();
    expect(
      planDetailOf(
        node('Seq Scan', [c('filter', 'Filter', '(a = 1)')], 'group:0:Seq Scan:events'),
        'postgresql'
      )
    ).toBeUndefined();
  });
});

describe('planDetailOf, MongoDB, SQLite and ClickHouse', () => {
  it("says a MongoDB stage's main argument", () => {
    expect(
      planDetailOf(
        node('COLLSCAN', [c('filter', 'Filter', "{ status: { $eq: 'refunded' } }")]),
        'mongodb'
      )
    ).toBe("{ status: { $eq: 'refunded' } }");
    expect(
      planDetailOf(node('IXSCAN', [c('index', 'Bounds of status', "['paid', 'paid']")]), 'mongodb')
    ).toBe("status ['paid', 'paid']");
    expect(planDetailOf(node('SORT', [c('sort', 'Sort', '{ total: -1 }')]), 'mongodb')).toBe(
      '{ total: -1 }'
    );
    expect(planDetailOf(node('$limit', [c('other', 'Stage', '100')]), 'mongodb')).toBe('100');
  });

  it("says a SQLite SEARCH's key columns", () => {
    expect(planDetailOf(node('SEARCH', [c('index', 'Constraint', 'region=?')]), 'sqlite')).toBe(
      'region=?'
    );
    expect(planDetailOf(node('SCAN', []), 'sqlite')).toBeUndefined();
    // The row says its access already: no second "(rowid=?)".
    const search = {
      ...node('SEARCH', [c('index', 'Constraint', '(rowid=?)')]),
      access: 'USING INTEGER PRIMARY KEY (rowid=?)'
    };
    expect(planDetailOf(search, 'sqlite')).toBeUndefined();
  });

  it("says a ClickHouse step's sort keys, its prewhere, then its index condition", () => {
    expect(planDetailOf(node('Sorting', [c('sort', 'Sort', 'd DESC')]), 'clickhouse')).toBe(
      'd DESC'
    );
    expect(
      planDetailOf(
        node('ReadFromMergeTree', [
          c('index', 'PrimaryKey (k)', 'and((k in [100000, +Inf)), (k in (-Inf, 300000]))'),
          c('filter', 'Prewhere', "equals(s, '42')")
        ]),
        'clickhouse'
      )
    ).toBe("equals(s, '42')");
  });
});

describe('plainSqlCondition: PostgreSQL text without its casts', () => {
  it.each([
    ["(created_at >= '2026-01-01'::timestamp without time zone)", "created_at >= '2026-01-01'"],
    [
      "(created_at >= '2026-01-01 10:00+02'::timestamp with time zone)",
      "created_at >= '2026-01-01 10:00+02'"
    ],
    ["(t < '10:00'::time without time zone)", "t < '10:00'"],
    ['(x = 1.5::double precision)', 'x = 1.5'],
    ["((name)::text = 'a'::character varying(20))", "name = 'a'"],
    ["(b = '101'::bit varying)", "b = '101'"],
    ['(total = 10.00::numeric(10,2))', 'total = 10.00'],
    ["(code = 'abc'::character(3))", "code = 'abc'"],
    ["(tags = '{a}'::text[])", "tags = '{a}'"],
    ['(s = \'x\'::"MyType")', "s = 'x'"],
    ["(status = 'paid'::public.order_status)", "status = 'paid'"],
    ["((status)::text = ANY ('{a,b}'::text[]))", "status = ANY ('{a,b}')"],
    ["(note = 'a::b'::text)", "note = 'a::b'"],
    ["(note = 'x (y) z'::text)", "note = 'x (y) z'"],
    ["((status)::text = 'paid'::text)", "status = 'paid'"],
    ['(o.customer_id = c.id)', 'o.customer_id = c.id']
  ])('%s', (text, plain) => {
    expect(plainSqlCondition(text)).toBe(plain);
  });

  it.each([
    ["(lower(name) = 'abc'::text)", "lower(name) = 'abc'"],
    ['(length(note) > 10)', 'length(note) > 10'],
    ['(abs(x) < 1)', 'abs(x) < 1'],
    ["(lower((name)::text) = 'abc'::text)", "lower(name) = 'abc'"],
    ["((status)::text = 'paid'::text)", "status = 'paid'"],
    ['(id = ANY (ids))', 'id = ANY (ids)'],
    ['(id = ALL (ids))', 'id = ALL (ids)'],
    ['(id IN (x))', 'id IN (x)'],
    ['(public.f(x) > 1)', 'public.f(x) > 1'],
    ['("MyFn"(x) > 1)', '"MyFn"(x) > 1'],
    ['(count(*) > 1)', 'count(*) > 1']
  ])('keeps the brackets of a call or a list, %s', (text, plain) => {
    expect(plainSqlCondition(text)).toBe(plain);
  });

  it.each([
    ["(created_at >= '2026-01-01'::timestamp(3) without time zone)", "created_at >= '2026-01-01'"],
    ["(t < '10:00'::time(6) with time zone)", "t < '10:00'"]
  ])('a type with its size before its tail, %s', (text, plain) => {
    expect(plainSqlCondition(text)).toBe(plain);
  });

  it("returns the server's text unchanged when the shape is not known", () => {
    for (const text of ["(a = 'x)", '(x = 1::)', '((a = 1)', '(a = 1::text extra words)']) {
      expect(plainSqlCondition(text)).toBe(text);
    }
  });
});
