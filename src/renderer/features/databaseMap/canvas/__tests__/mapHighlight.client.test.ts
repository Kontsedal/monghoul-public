import { mapHighlight } from '@renderer/features/databaseMap/canvas/mapHighlight';
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { describe, expect, it } from 'vitest';

const rel = (
  id: string,
  source: string,
  path: string,
  target: string
): DatabaseMapRelationship => ({
  id,
  source: { collection: source, path },
  target: { collection: target, path: '_id' },
  tier: 'verified',
  score: 90,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
});

const SHOWN = [
  rel('o-c', 'orders', 'customerId', 'customers'),
  rel('o-p', 'orders', 'items.productId', 'products'),
  rel('p-cat', 'products', 'categoryId', 'categories'),
  rel('s-u', 'sessions', 'userId', 'users')
];

describe('mapHighlight', () => {
  it('dims nothing with nothing selected', () => {
    const h = mapHighlight(SHOWN, null, null, null);
    expect(['orders', 'users'].map(h.box)).toEqual(['normal', 'normal']);
    expect(h.edge('s-u')).toBe('normal');
  });

  it('keeps a selected collection and its neighbours, and dims the rest', () => {
    const h = mapHighlight(SHOWN, { kind: 'collection', name: 'orders' }, null, null);
    expect(h.box('orders')).toBe('selected');
    expect(h.box('customers')).toBe('related');
    expect(h.box('products')).toBe('related');
    expect(h.box('categories')).toBe('dim');
    expect(h.box('sessions')).toBe('dim');
    expect(h.edge('o-c')).toBe('strong');
    expect(h.edge('p-cat')).toBe('dim');
  });

  it('keeps a selected reference, its two ends and their rows', () => {
    const h = mapHighlight(SHOWN, { kind: 'relationship', id: 'o-p' }, SHOWN[1] ?? null, null);
    expect(h.edge('o-p')).toBe('selected');
    expect(h.edge('o-c')).toBe('dim');
    expect(h.box('orders')).toBe('related');
    expect(h.box('customers')).toBe('dim');
    expect(h.rows('orders')).toEqual(['items.productId']);
    expect(h.rows('products')).toEqual(['_id']);
  });

  it('emphasises the lines of a box under the pointer and dims nothing', () => {
    const h = mapHighlight(SHOWN, null, null, { kind: 'box', name: 'products' });
    expect(h.edge('o-p')).toBe('strong');
    expect(h.edge('p-cat')).toBe('strong');
    expect(h.edge('o-c')).toBe('normal');
    expect(h.box('users')).toBe('normal');
  });

  it('dims nothing for a selected collection with no reference on the map', () => {
    const h = mapHighlight(SHOWN, { kind: 'collection', name: 'audit_log' }, null, null);
    expect(h.box('orders')).toBe('normal');
  });
});
