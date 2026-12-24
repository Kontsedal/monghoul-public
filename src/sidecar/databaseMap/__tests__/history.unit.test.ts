import { describe, expect, it } from 'bun:test';
import { findingText } from '@shared/databaseMap/databaseMapFindings';
import { buildSnapshot, newlySeen, readSnapshot } from '@sidecar/databaseMap/history';

const BASELINE_AT = '2026-09-21T13:00:00.000Z';

describe('buildSnapshot', () => {
  it('keeps the counts of each sampled collection, and no view', () => {
    const snapshot = buildSnapshot({
      orders: {
        kind: 'collection',
        status: 'done',
        documents: 1200,
        sampled: 100,
        fieldStats: { total: { documents: 100, types: { number: 100 } } }
      },
      slow: { kind: 'collection', status: 'unknown', documents: 9 },
      bigOrders: { kind: 'view', status: 'skipped' }
    });
    expect(snapshot).toEqual({
      collections: {
        orders: {
          documents: 1200,
          sampled: 100,
          fields: { total: { documents: 100, types: { number: 100 } } }
        },
        slow: { documents: 9 }
      }
    });
    expect(readSnapshot(snapshot)).toEqual(snapshot);
    expect(readSnapshot('nonsense')).toBeNull();
  });
});

describe('newlySeen', () => {
  const baseline = {
    collections: {
      orders: {
        sampled: 100,
        fields: {
          _id: { documents: 100, types: { ObjectId: 100 } },
          total: { documents: 100, types: { number: 100 } }
        }
      },
      // Sampled before snapshots existed: nothing to compare its fields with.
      reviews: { documents: 30 }
    }
  };

  it('lists a new collection, a new field and a new type, and not what the sample missed', () => {
    const current = {
      collections: {
        orders: {
          sampled: 100,
          fields: {
            _id: { documents: 100, types: { ObjectId: 100 } },
            total: { documents: 100, types: { number: 94, string: 6 } },
            giftMessage: { documents: 4, types: { string: 4 } },
            'giftMessage.text': { documents: 4, types: { string: 4 } }
          }
        },
        reviews: {
          sampled: 30,
          fields: { _id: { documents: 30, types: { ObjectId: 30 } } }
        },
        feature_flags: { documents: 18, sampled: 18, fields: {} }
      }
    };
    const found = newlySeen(current, baseline, BASELINE_AT);
    expect(found.map((f) => f.id)).toEqual([
      'new-type:orders:total:string',
      'new-field:orders:giftMessage',
      'new-collection:feature_flags'
    ]);
    const [type, field] = found;
    expect(findingText({ ...type!, hidden: false } as never)).toBe(
      'string in 6 of 100 sampled orders. On 21 Sep the sample held only number values here.'
    );
    expect(findingText({ ...field!, hidden: false } as never)).toBe(
      'In 4 of 100 sampled orders. None of the 100 sampled on 21 Sep had it.'
    );
  });
});
