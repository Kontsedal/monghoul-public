import { extractReferencedCollections } from '@renderer/editor/mongodb/parse/extractReferencedCollections';
import { describe, expect, it } from 'vitest';

describe('extractReferencedCollections', () => {
  it('detects db.collection("name")', () => {
    expect(extractReferencedCollections('db.collection("users").find({})')).toEqual(['users']);
  });

  it('detects db.getCollection("name")', () => {
    expect(extractReferencedCollections('db.getCollection("orders").find({})')).toEqual(['orders']);
  });

  it('detects collection() without db prefix', () => {
    expect(extractReferencedCollections('collection("logs").find({})')).toEqual(['logs']);
  });

  it('detects single-quoted names', () => {
    expect(extractReferencedCollections("db.collection('users').find({})")).toEqual(['users']);
  });

  it('detects $lookup from', () => {
    const code = `db.collection("orders").aggregate([
      { $lookup: { from: "customers", localField: "cid", foreignField: "_id", as: "c" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    expect(names).toContain('customers');
  });

  it('detects $graphLookup from', () => {
    const code = `db.collection("employees").aggregate([
      { $graphLookup: { from: "employees", startWith: "$managerId", connectFromField: "managerId", connectToField: "_id", as: "chain" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('employees');
  });

  it('detects $unionWith coll', () => {
    const code = `db.collection("orders").aggregate([
      { $unionWith: { coll: "archive_orders" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    expect(names).toContain('archive_orders');
  });

  it('detects $merge into', () => {
    const code = `db.collection("orders").aggregate([
      { $merge: { into: "order_summary" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    expect(names).toContain('order_summary');
  });

  it('detects $out string form', () => {
    const code = `db.collection("orders").aggregate([
      { $out: "order_backup" }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    expect(names).toContain('order_backup');
  });

  it('detects multiple collections from different sources', () => {
    const code = `db.collection("orders").aggregate([
      { $lookup: { from: "customers", as: "c" } },
      { $lookup: { from: "products", as: "p" } },
      { $out: "enriched_orders" }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    expect(names).toContain('customers');
    expect(names).toContain('products');
    expect(names).toContain('enriched_orders');
  });

  it('deduplicates collection names', () => {
    const code = `db.collection("orders").aggregate([
      { $lookup: { from: "orders", as: "self" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names.filter((n) => n === 'orders').length).toBe(1);
  });

  it('returns sorted names', () => {
    const code = `db.collection("zebra").aggregate([
      { $lookup: { from: "alpha", as: "a" } },
      { $lookup: { from: "beta", as: "b" } }
    ])`;
    const names = extractReferencedCollections(code);
    expect(names).toEqual(['alpha', 'beta', 'zebra']);
  });

  it('returns empty for code without collections', () => {
    expect(extractReferencedCollections('const x = 1 + 2;')).toEqual([]);
  });

  it('handles empty string', () => {
    expect(extractReferencedCollections('')).toEqual([]);
  });

  it('handles incomplete $lookup (mid-typing) — only detects completed strings', () => {
    const code = `db.collection("orders").aggregate([
      { $lookup: { from: "cust`;
    const names = extractReferencedCollections(code);
    expect(names).toContain('orders');
    // "cust" has no closing quote — not yet a valid collection reference
    expect(names).not.toContain('cust');
  });

  // `db.orders.find(…)` is documented as equivalent to `db.collection('orders')`, so it must
  // trigger schema analysis. Otherwise a tab written the shell way gives the completion provider
  // nothing to suggest from.

  it('detects the db.orders shorthand', () => {
    expect(extractReferencedCollections('db.orders.find({})')).toEqual(['orders']);
    expect(extractReferencedCollections('db.orders.aggregate([{ $match: {} }])')).toEqual([
      'orders'
    ]);
    expect(extractReferencedCollections('db.users.updateOne({}, { $set: {} })')).toEqual(['users']);
  });

  it('detects both spellings in one tab', () => {
    const code = 'db.orders.find({});\ndb.collection("users").find({});';
    expect(extractReferencedCollections(code)).toEqual(['orders', 'users']);
  });

  it('does not read the driver’s own db members as collections', () => {
    // `stats`, `admin` and `command` are what the shorthand loses to, per the sandbox docs.
    expect(extractReferencedCollections('db.admin.command({ ping: 1 })')).toEqual([]);
    expect(extractReferencedCollections('db.stats.find({})')).toEqual([]);
  });

  it('does not read a bare db.orders reference as one', () => {
    // A method call is required, so a half-typed name does not start a schema analysis.
    expect(extractReferencedCollections('const c = db.orders')).toEqual([]);
    expect(extractReferencedCollections('db.aggregate([{ $documents: [] }])')).toEqual([]);
  });
});
