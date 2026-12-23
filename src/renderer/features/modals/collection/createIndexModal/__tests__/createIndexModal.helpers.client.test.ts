import {
  fieldPathOptions,
  flattenFields,
  shellText
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.helpers';
import { describe, expect, it } from 'vitest';

describe('flattenFields', () => {
  it('lists a flat schema in order', () => {
    expect(
      flattenFields([
        { name: 'status', types: ['string'], count: 10 },
        { name: 'total', types: ['int32', 'double'], count: 10 }
      ])
    ).toEqual([
      { path: 'status', types: ['string'] },
      { path: 'total', types: ['int32', 'double'] }
    ]);
  });

  it('dots nested paths and keeps a parent before its children', () => {
    expect(
      flattenFields([
        {
          name: 'address',
          types: ['object'],
          count: 10,
          nested: [
            { name: 'city', types: ['string'], count: 10 },
            {
              name: 'geo',
              types: ['object'],
              count: 5,
              nested: [{ name: 'lat', types: ['double'], count: 5 }]
            }
          ]
        }
      ]).map((field) => field.path)
    ).toEqual(['address', 'address.city', 'address.geo', 'address.geo.lat']);
  });

  it('is empty for an empty schema', () => {
    expect(flattenFields([])).toEqual([]);
  });
});

describe('fieldPathOptions', () => {
  const schemas = [
    {
      collectionName: 'orders',
      schema: {
        fields: [
          { name: 'status', types: ['string'], count: 10 },
          {
            name: 'customer',
            types: ['object'],
            count: 10,
            nested: [{ name: 'email', types: ['string'], count: 10 }]
          }
        ]
      }
    },
    { collectionName: 'users', schema: { fields: [{ name: 'name', types: ['string'], count: 1 }] } }
  ];

  it('picks the requested collection and describes each path by its types', () => {
    expect(fieldPathOptions(schemas, 'orders')).toEqual([
      { value: 'status', label: 'status', description: 'string' },
      { value: 'customer', label: 'customer', description: 'object' },
      { value: 'customer.email', label: 'customer.email', description: 'string' }
    ]);
  });

  it('joins multiple sampled types', () => {
    const mixed = [
      {
        collectionName: 'orders',
        schema: { fields: [{ name: 'id', types: ['int32', 'string'], count: 2 }] }
      }
    ];
    expect(fieldPathOptions(mixed, 'orders')[0]?.description).toBe('int32 | string');
  });

  it('is empty when the schema has not loaded, or the collection was never sampled', () => {
    expect(fieldPathOptions(undefined, 'orders')).toEqual([]);
    expect(fieldPathOptions(schemas, 'unsampled')).toEqual([]);
    expect(fieldPathOptions([{ collectionName: 'orders', schema: null }], 'orders')).toEqual([]);
  });
});

describe('shellText (the preview in one style)', () => {
  it('writes the options as the keys are written: shell style, not raw JSON', () => {
    expect(shellText({ name: 'status_1_en_2', collation: { locale: 'en', strength: 2 } })).toBe(
      "{ name: 'status_1_en_2', collation: { locale: 'en', strength: 2 } }"
    );
    expect(shellText({ 'a.b': true, list: [1, 'x'], none: null })).toBe(
      "{ 'a.b': true, list: [1, 'x'], none: null }"
    );
    // A backslash and an apostrophe: the preview's literal is the value sent.
    const back = String.fromCharCode(92);
    expect(shellText({ name: `a${back}nb`, "it's": 1 })).toBe(
      `{ name: ${JSON.stringify(`a${back}nb`)}, ${JSON.stringify("it's")}: 1 }`
    );
  });
});
