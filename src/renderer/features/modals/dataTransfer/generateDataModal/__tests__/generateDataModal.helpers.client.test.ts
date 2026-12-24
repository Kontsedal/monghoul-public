/**
 * Pure tests for the field-tree helpers. They need no hook, mock or render. Real ids are fine for
 * "two nodes differ".
 */

import {
  countEnabledFields,
  createFieldNode,
  deleteFieldRecursive,
  schemaToFieldNodes,
  updateFieldsRecursive
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.helpers';
import type { FieldNode } from '@shared/types';
import { describe, expect, it } from 'vitest';

describe('createFieldNode', () => {
  it('creates a string field with faker value config', () => {
    const node = createFieldNode('name', 'string');
    expect(node.name).toBe('name');
    expect(node.type).toBe('string');
    expect(node.enabled).toBe(true);
    expect(node.nullProbability).toBe(0);
    expect(node.valueConfig?.mode).toBe('faker');
    expect(node.children).toBeUndefined();
    expect(node.arrayConfig).toBeUndefined();
  });

  it('creates a number field with range value config', () => {
    const node = createFieldNode('age', 'number');
    expect(node.type).toBe('number');
    expect(node.valueConfig?.mode).toBe('range');
    expect(node.valueConfig?.numberRange).toEqual({ min: 0, max: 100, decimals: 0 });
  });

  it('creates a boolean field with faker value config', () => {
    const node = createFieldNode('active', 'boolean');
    expect(node.type).toBe('boolean');
    expect(node.valueConfig?.mode).toBe('faker');
  });

  it('creates a date field with faker value config', () => {
    const node = createFieldNode('createdAt', 'date');
    expect(node.type).toBe('date');
    expect(node.valueConfig?.mode).toBe('faker');
  });

  it('creates an objectId field with faker value config', () => {
    const node = createFieldNode('ref', 'objectId');
    expect(node.type).toBe('objectId');
    expect(node.valueConfig?.mode).toBe('faker');
  });

  it('creates an object field with empty children array', () => {
    const node = createFieldNode('address', 'object');
    expect(node.type).toBe('object');
    expect(node.children).toEqual([]);
    expect(node.valueConfig).toBeUndefined();
    expect(node.arrayConfig).toBeUndefined();
  });

  it('creates an array field with arrayConfig', () => {
    const node = createFieldNode('tags', 'array');
    expect(node.type).toBe('array');
    expect(node.arrayConfig).toBeDefined();
    expect(node.arrayConfig?.minLength).toBe(1);
    expect(node.arrayConfig?.maxLength).toBe(5);
    expect(node.arrayConfig?.elementType).toBe('string');
    expect(node.arrayConfig?.elementValueConfig?.mode).toBe('faker');
    expect(node.children).toBeUndefined();
    expect(node.valueConfig).toBeUndefined();
  });

  it('generates a unique id for each node', () => {
    const a = createFieldNode('a', 'string');
    const b = createFieldNode('b', 'string');
    expect(a.id).toBeTruthy();
    expect(b.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
  });
});

/**
 * The field NAME picks the default, not only the type. Keyed on the type alone, every string
 * field would open on Lorem Ipsum: a schema-seeded `customers` collection would preview
 * `"email": "adversus"`, and each field would cost a click to correct on a modal whose whole
 * argument is that it already knows the collection.
 */
describe('createFieldNode, and what the name is worth', () => {
  const faker = (node: FieldNode): string =>
    `${node.valueConfig?.fakerCategory}.${node.valueConfig?.fakerMethod}`;

  it('seeds a conventional string field from its name', () => {
    expect(faker(createFieldNode('email', 'string'))).toBe('internet.email');
    expect(faker(createFieldNode('phone', 'string'))).toBe('phone.phoneNumber');
    expect(faker(createFieldNode('city', 'string'))).toBe('address.city');
    expect(faker(createFieldNode('avatar', 'string'))).toBe('image.avatar');
  });

  it('leaves a name it does not know on the type default', () => {
    expect(faker(createFieldNode('sku', 'string'))).toBe('lorem.word');
    expect(faker(createFieldNode('notes', 'string'))).toBe('lorem.word');
  });

  it('keeps a number on its RANGE, whatever it is called', () => {
    // `price` matches the name table, and a number must not be pushed into faker mode by it:
    // `commerce.price` renders a string, so it would replace a number with text.
    const node = createFieldNode('price', 'number');
    expect(node.valueConfig?.mode).toBe('range');
    expect(node.valueConfig?.numberRange).toEqual({ min: 0, max: 100, decimals: 0 });
  });

  it('keeps a date on a date, and an objectId on an ObjectId', () => {
    expect(faker(createFieldNode('name', 'date'))).toBe('date.past');
    expect(faker(createFieldNode('email', 'objectId'))).toBe('database.mongodbObjectId');
  });

  it('seeds a whole sampled customers collection, nested fields included', () => {
    // The end-to-end case: `email`, `firstName`, `phone`, `avatar` and `address.city` must not ALL
    // land on Lorem Ipsum. The nested half matters on its own: `schemaToFieldNodes` recurses with
    // `field.name`, so what the table is matched against is the LAST path segment, and
    // `address.city` is looked up as `city`.
    const str = (name: string) => ({ name, types: ['string'], count: 10 });
    const nodes = schemaToFieldNodes([
      { name: '_id', types: ['ObjectId'], count: 10 },
      str('email'),
      str('firstName'),
      str('phone'),
      str('avatar'),
      str('sku'),
      {
        name: 'address',
        types: ['object'],
        count: 10,
        nested: [str('city'), str('country'), str('zip')]
      }
    ]);

    const methodOf = (name: string): string => {
      const node = nodes.find((n) => n.name === name);
      return `${node?.valueConfig?.fakerCategory}.${node?.valueConfig?.fakerMethod}`;
    };

    expect(methodOf('email')).toBe('internet.email');
    expect(methodOf('firstName')).toBe('name.firstName');
    expect(methodOf('phone')).toBe('phone.phoneNumber');
    expect(methodOf('avatar')).toBe('image.avatar');
    // Not every field is conventional, and an unknown one is left exactly as it was.
    expect(methodOf('sku')).toBe('lorem.word');

    const address = nodes.find((n) => n.name === 'address');
    const nested = (name: string): string => {
      const child = address?.children?.find((c) => c.name === name);
      return `${child?.valueConfig?.fakerCategory}.${child?.valueConfig?.fakerMethod}`;
    };
    expect(nested('city')).toBe('address.city');
    expect(nested('country')).toBe('address.country');
    expect(nested('zip')).toBe('address.zipCode');
  });
});

describe('schemaToFieldNodes', () => {
  it('maps sampled types onto generator types and turns _id off', () => {
    const nodes = schemaToFieldNodes([
      { name: '_id', types: ['ObjectId'], count: 100 },
      { name: 'username', types: ['string'], count: 100 },
      { name: 'age', types: ['int32'], count: 95 },
      { name: 'active', types: ['bool'], count: 90 },
      { name: 'createdAt', types: ['Date'], count: 90 }
    ]);

    expect(nodes.map((n) => [n.name, n.type, n.enabled])).toEqual([
      ['_id', 'objectId', false],
      ['username', 'string', true],
      ['age', 'number', true],
      ['active', 'boolean', true],
      ['createdAt', 'date', true]
    ]);
  });

  it('uses list mode when the sample found enum values', () => {
    const [node] = schemaToFieldNodes([
      { name: 'status', types: ['string'], count: 100, enumValues: ['new', 'done'] }
    ]);
    expect(node?.valueConfig?.mode).toBe('list');
    expect(node?.valueConfig?.valueList).toEqual(['new', 'done']);
  });

  it('recurses into nested objects and arrays of objects', () => {
    const nodes = schemaToFieldNodes([
      {
        name: 'address',
        types: ['object'],
        count: 10,
        nested: [{ name: 'city', types: ['string'], count: 10 }]
      },
      {
        name: 'items',
        types: ['array<object>'],
        count: 10,
        nested: [{ name: 'sku', types: ['string'], count: 10 }]
      }
    ]);

    expect(nodes[0]?.type).toBe('object');
    expect(nodes[0]?.children?.map((c) => c.name)).toEqual(['city']);
    expect(nodes[1]?.type).toBe('array');
    expect(nodes[1]?.arrayConfig?.elementType).toBe('object');
    expect(nodes[1]?.arrayConfig?.elementChildren?.map((c) => c.name)).toEqual(['sku']);
  });

  it('drops fields with no name', () => {
    expect(schemaToFieldNodes([{ name: '', types: ['string'], count: 1 }])).toEqual([]);
  });

  // The analyzer reports BSON types by constructor name (`schemaService.ts`), so they are not
  // lower case, and the mapping must not compare against lower-case names.
  it('maps BSON type names, which are not lower case', () => {
    const nodes = schemaToFieldNodes([
      { name: 'views', types: ['Long'], count: 10 },
      { name: 'score', types: ['Double'], count: 10 },
      { name: 'rank', types: ['Int32'], count: 10 },
      { name: 'total', types: ['Decimal128'], count: 10 },
      { name: 'ref', types: ['ObjectId'], count: 10 }
    ]);
    expect(nodes.map((n) => n.type)).toEqual(['number', 'number', 'number', 'number', 'objectId']);
  });

  it('picks the first sampled type that is not null', () => {
    // Types arrive sorted, and `null` sorts before `number`, so a nullable number must not be read
    // as the literal type `null`.
    const [node] = schemaToFieldNodes([{ name: 'age', types: ['null', 'number'], count: 10 }]);
    expect(node?.type).toBe('number');
  });

  it('keeps the element type of an array of primitives', () => {
    const nodes = schemaToFieldNodes([
      { name: 'scores', types: ['array<Double>'], count: 10 },
      { name: 'tags', types: ['array<string>'], count: 10 },
      { name: 'seenAt', types: ['array<Date>'], count: 10 },
      { name: 'flags', types: ['array<boolean|null>'], count: 10 }
    ]);

    expect(nodes.map((n) => n.arrayConfig?.elementType)).toEqual([
      'number',
      'string',
      'date',
      'boolean'
    ]);
    // A numeric element must carry a numeric value config, or it generates words anyway.
    expect(nodes[0]?.arrayConfig?.elementValueConfig?.mode).toBe('range');
    expect(nodes[1]?.arrayConfig?.elementValueConfig?.mode).toBe('faker');
  });

  it('generates a GeoJSON Point as exactly two in-range numbers', () => {
    const nodes = schemaToFieldNodes([
      { name: 'coordinates', types: ['array<Double>'], count: 10 },
      { name: 'type', types: ['string'], count: 10, enumValues: ['Point'] }
    ]);

    const coords = nodes[0]?.arrayConfig;
    expect(coords?.minLength).toBe(2);
    expect(coords?.maxLength).toBe(2);
    expect(coords?.elementType).toBe('number');
    // ±90 is legal as both a latitude and a longitude, so either field order inserts.
    expect(coords?.elementValueConfig?.numberRange).toEqual({ min: -90, max: 90, decimals: 6 });
  });

  it('generates two coordinate pairs for a nested geometry', () => {
    const nodes = schemaToFieldNodes([
      { name: 'coordinates', types: ['array<array>'], count: 10 },
      { name: 'type', types: ['string'], count: 10, enumValues: ['LineString'] }
    ]);

    expect(nodes[0]?.arrayConfig?.elementType).toBe('array');
    expect(nodes[0]?.arrayConfig?.nestedArrayConfig?.minLength).toBe(2);
    expect(nodes[0]?.arrayConfig?.nestedArrayConfig?.elementType).toBe('number');
  });

  /**
   * Every geometry's `coordinates`. A Polygon needs a CLOSED ring, and every element of an
   * `arrayConfig` is otherwise drawn independently, so nothing in the tree could tie the last
   * vertex back to the first. Mongo refuses an unclosed ring with `Loop is not closed`.
   *
   * The analyzer cannot tell these apart on its own: it records one level of element type, so
   * LineString, Polygon and MultiPolygon all arrive as `array<array>`. The sibling `type` enum is
   * the only discriminator, which is why each case sets it.
   */
  describe('GeoJSON coordinates, by the geometry the type field names', () => {
    const coordsFor = (geometry: string, elements = 'array<array>') =>
      schemaToFieldNodes([
        { name: 'coordinates', types: [elements], count: 10 },
        { name: 'type', types: ['string'], count: 10, enumValues: [geometry] }
      ])[0]?.arrayConfig;

    /** Descend `depth` levels of `nestedArrayConfig`. */
    const nest = (cfg: FieldNode['arrayConfig'], depth: number): FieldNode['arrayConfig'] => {
      let at = cfg;
      for (let i = 0; i < depth; i++) at = at?.nestedArrayConfig;
      return at;
    };

    /**
     * GeoJSON fixes the order, and it is longitude first. One `elementValueConfig` describes every
     * element alike, so both members would take +-90 (the narrower range) and a generated longitude
     * could never exceed 90 degrees. A 2dsphere index accepts that happily: the data would be legal
     * and wrong on a map.
     */
    it('gives longitude and latitude their own ranges, in that order', () => {
      const pair = coordsFor('Point');

      expect(pair?.elementValueConfigByIndex).toHaveLength(2);
      expect(pair?.elementValueConfigByIndex?.[0]?.numberRange).toEqual({
        min: -180,
        max: 180,
        decimals: 6
      });
      expect(pair?.elementValueConfigByIndex?.[1]?.numberRange).toEqual({
        min: -90,
        max: 90,
        decimals: 6
      });
    });

    it('carries the per-position ranges down to a ring vertex too', () => {
      // The tuple is the POSITION, wherever it sits. A Polygon's vertices are the same pair as a
      // bare Point, so nesting must not lose the distinction between the two members.
      const vertex = nest(coordsFor('Polygon'), 2);

      expect(vertex?.elementValueConfigByIndex?.[0]?.numberRange?.max).toBe(180);
      expect(vertex?.elementValueConfigByIndex?.[1]?.numberRange?.max).toBe(90);
    });

    it('wraps a CLOSED ring for a Polygon', () => {
      const coords = coordsFor('Polygon');

      // coordinates -> [ring]
      expect(coords?.minLength).toBe(1);
      expect(coords?.maxLength).toBe(1);
      // ring -> 3 vertices, closed, so four positions reach Mongo.
      const ring = nest(coords, 1);
      expect(ring?.minLength).toBe(3);
      expect(ring?.maxLength).toBe(3);
      expect(ring?.closeRing).toBe(true);
      // vertex -> a coordinate pair
      expect(nest(coords, 2)?.elementType).toBe('number');
      expect(nest(coords, 2)?.minLength).toBe(2);
    });

    /**
     * Three vertices is measured, not cautious. Against a real 2dsphere index, 60 inserts each:
     * an unclosed 2-position ring took 0/60, three random vertices plus the repeat took 60/60,
     * and FIVE random vertices took 22/60 — past three they cross their own edges most of the
     * time. Two thirds of a run failing looks intermittent, which is worse than always failing.
     */
    it('fixes the ring at three vertices rather than a range', () => {
      const ring = nest(coordsFor('Polygon'), 1);

      expect(ring?.minLength).toBe(ring?.maxLength);
      expect(ring?.minLength).toBe(3);
    });

    it('wraps one level further for a MultiPolygon', () => {
      const coords = coordsFor('MultiPolygon');

      expect(nest(coords, 2)?.closeRing).toBe(true);
      expect(nest(coords, 3)?.elementType).toBe('number');
    });

    it('wraps a line for a MultiLineString, and closes nothing', () => {
      const coords = coordsFor('MultiLineString');

      expect(nest(coords, 1)?.minLength).toBe(2);
      expect(nest(coords, 1)?.closeRing).toBeUndefined();
      expect(nest(coords, 2)?.elementType).toBe('number');
    });

    it('treats a MultiPoint like a LineString — two bare pairs', () => {
      const coords = coordsFor('MultiPoint');

      expect(coords?.minLength).toBe(2);
      expect(nest(coords, 1)?.elementType).toBe('number');
      expect(coords?.closeRing).toBeUndefined();
    });

    /**
     * A collection mixing geometries cannot be generated as any one of them, and neither can one
     * whose `type` carries no enum. Both fall back to the element type. A Polygon landing here is
     * still refused by Mongo, and the fix for that is enum detection on `type`, not a guess.
     */
    it('falls back to the element type when the geometry is not decidable', () => {
      const mixed = schemaToFieldNodes([
        { name: 'coordinates', types: ['array<array>'], count: 10 },
        { name: 'type', types: ['string'], count: 10, enumValues: ['Point', 'Polygon'] }
      ])[0]?.arrayConfig;
      expect(mixed?.minLength).toBe(2);
      expect(mixed?.nestedArrayConfig?.elementType).toBe('number');
      expect(mixed?.closeRing).toBeUndefined();

      const noEnum = schemaToFieldNodes([
        { name: 'coordinates', types: ['array<Double>'], count: 10 },
        { name: 'type', types: ['string'], count: 10 }
      ])[0]?.arrayConfig;
      expect(noEnum?.elementType).toBe('number');
      expect(noEnum?.minLength).toBe(2);
    });

    it('is not geo at all when the type field names no geometry', () => {
      const node = schemaToFieldNodes([
        { name: 'coordinates', types: ['array<Double>'], count: 10 },
        { name: 'type', types: ['string'], count: 10, enumValues: ['home', 'work'] }
      ])[0];

      // The ordinary array treatment: 1-5 elements, 0-100, no geo range.
      expect(node?.arrayConfig?.maxLength).toBe(5);
      expect(node?.arrayConfig?.elementValueConfig?.numberRange).toEqual({
        min: 0,
        max: 100,
        decimals: 0
      });
    });
  });

  it('leaves a coordinates array alone when no type field sits beside it', () => {
    const [node] = schemaToFieldNodes([
      { name: 'coordinates', types: ['array<Double>'], count: 10 }
    ]);
    expect(node?.arrayConfig?.maxLength).toBe(5);
    expect(node?.arrayConfig?.elementValueConfig?.numberRange).toEqual({
      min: 0,
      max: 100,
      decimals: 0
    });
  });

  it('marks the fields a unique index covers, at any depth, and never _id', () => {
    const nodes = schemaToFieldNodes(
      [
        { name: '_id', types: ['ObjectId'], count: 10 },
        { name: 'username', types: ['string'], count: 10 },
        { name: 'nickname', types: ['string'], count: 10 },
        {
          name: 'profile',
          types: ['object'],
          count: 10,
          nested: [{ name: 'email', types: ['string'], count: 10 }]
        }
      ],
      new Set(['_id', 'username', 'profile.email'])
    );

    expect(nodes[0]?.unique).toBeUndefined();
    expect(nodes[1]?.unique).toBe(true);
    expect(nodes[2]?.unique).toBeUndefined();
    expect(nodes[3]?.children?.[0]?.unique).toBe(true);
  });
});

describe('updateFieldsRecursive', () => {
  it('updates a top-level field by id', () => {
    const fields = [createFieldNode('a', 'string'), createFieldNode('b', 'number')];
    const result = updateFieldsRecursive(fields, fields[0]!.id, (n) => ({
      ...n,
      name: 'updated'
    }));
    expect(result[0]!.name).toBe('updated');
    expect(result[1]!.name).toBe('b');
  });

  it('updates a nested field inside object children', () => {
    const child = createFieldNode('street', 'string');
    const parent = createFieldNode('address', 'object');
    parent.children = [child];

    const result = updateFieldsRecursive([parent], child.id, (n) => ({
      ...n,
      name: 'avenue'
    }));
    expect(result[0]!.children![0]!.name).toBe('avenue');
  });

  it('updates a field inside arrayConfig.elementChildren', () => {
    const child = createFieldNode('city', 'string');
    const arr = createFieldNode('locations', 'array');
    arr.arrayConfig = {
      minLength: 1,
      maxLength: 3,
      elementType: 'object',
      elementChildren: [child]
    };

    const result = updateFieldsRecursive([arr], child.id, (n) => ({
      ...n,
      name: 'town'
    }));
    expect(result[0]!.arrayConfig!.elementChildren![0]!.name).toBe('town');
  });

  it('returns the same reference when target not found', () => {
    const fields = [createFieldNode('a', 'string')];
    const result = updateFieldsRecursive(fields, 'nonexistent', (n) => ({
      ...n,
      name: 'x'
    }));
    expect(result[0]).toBe(fields[0]);
  });

  it('updates deeply nested children (grandchild)', () => {
    const grandchild = createFieldNode('zip', 'string');
    const child = createFieldNode('location', 'object');
    child.children = [grandchild];
    const parent = createFieldNode('address', 'object');
    parent.children = [child];

    const result = updateFieldsRecursive([parent], grandchild.id, (n) => ({
      ...n,
      name: 'postalCode'
    }));
    expect(result[0]!.children![0]!.children![0]!.name).toBe('postalCode');
  });

  /**
   * The two `!==` guards inside the helper exist so an untouched subtree keeps its identity and a
   * keystroke in one field does not re-render every other row. They must not compare against the
   * result of a `.map()`, which allocates a new array every time and would clone every node that
   * merely HAS children on every edit.
   */
  describe('what an edit leaves alone', () => {
    /** A sibling with children of its own, an array sibling, and the target three deep. */
    function tree() {
      const target = createFieldNode('zip', 'string');
      const inner = createFieldNode('location', 'object');
      inner.children = [target];
      const edited = createFieldNode('address', 'object');
      edited.children = [inner];

      const untouchedChild = createFieldNode('street', 'string');
      const untouched = createFieldNode('billing', 'object');
      untouched.children = [untouchedChild];

      const untouchedArray = createFieldNode('tags', 'array');
      untouchedArray.arrayConfig = {
        minLength: 1,
        maxLength: 3,
        elementType: 'object',
        elementChildren: [createFieldNode('label', 'string')]
      };

      return { target, inner, edited, untouched, untouchedChild, untouchedArray };
    }

    it('keeps every node off the path to the target, children and all', () => {
      const t = tree();
      const fields = [t.edited, t.untouched, t.untouchedArray];

      const result = updateFieldsRecursive(fields, t.target.id, (n) => ({ ...n, name: 'postal' }));

      expect(result[1]).toBe(t.untouched);
      expect(result[1]!.children).toBe(t.untouched.children);
      expect(result[2]).toBe(t.untouchedArray);
      expect(result[2]!.arrayConfig!.elementChildren).toBe(
        t.untouchedArray.arrayConfig!.elementChildren
      );
    });

    it('rebuilds only the path down to the edited node', () => {
      const t = tree();

      const result = updateFieldsRecursive([t.edited], t.target.id, (n) => ({
        ...n,
        name: 'postal'
      }));

      expect(result[0]).not.toBe(t.edited);
      expect(result[0]!.children![0]).not.toBe(t.inner);
      expect(result[0]!.children![0]!.children![0]).not.toBe(t.target);
    });

    it('hands back the very array it was given when nothing matched', () => {
      const t = tree();
      const fields = [t.edited, t.untouched];

      const result = updateFieldsRecursive(fields, 'nonexistent', (n) => ({ ...n, name: 'x' }));

      expect(result).toBe(fields);
    });

    it('hands it back when the updater returns the node unchanged', () => {
      const t = tree();
      const fields = [t.edited, t.untouched];

      const result = updateFieldsRecursive(fields, t.target.id, (n) => n);

      expect(result).toBe(fields);
    });
  });
});

describe('deleteFieldRecursive', () => {
  it('removes a top-level field', () => {
    const fields = [createFieldNode('a', 'string'), createFieldNode('b', 'number')];
    const result = deleteFieldRecursive(fields, fields[0]!.id);
    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe('b');
  });

  it('removes a nested field inside object children', () => {
    const child1 = createFieldNode('street', 'string');
    const child2 = createFieldNode('city', 'string');
    const parent = createFieldNode('address', 'object');
    parent.children = [child1, child2];

    const result = deleteFieldRecursive([parent], child1.id);
    expect(result[0]!.children).toHaveLength(1);
    expect(result[0]!.children![0]!.name).toBe('city');
  });

  it('removes a field inside arrayConfig.elementChildren', () => {
    const child1 = createFieldNode('x', 'string');
    const child2 = createFieldNode('y', 'number');
    const arr = createFieldNode('items', 'array');
    arr.arrayConfig = {
      minLength: 1,
      maxLength: 5,
      elementType: 'object',
      elementChildren: [child1, child2]
    };

    const result = deleteFieldRecursive([arr], child1.id);
    expect(result[0]!.arrayConfig!.elementChildren).toHaveLength(1);
    expect(result[0]!.arrayConfig!.elementChildren![0]!.name).toBe('y');
  });

  it('returns all fields when target id not found', () => {
    const fields = [createFieldNode('a', 'string')];
    const result = deleteFieldRecursive(fields, 'nonexistent');
    expect(result).toHaveLength(1);
  });
});

describe('countEnabledFields', () => {
  it('counts enabled top-level fields', () => {
    const a = createFieldNode('a', 'string');
    const b = createFieldNode('b', 'number');
    b.enabled = false;
    expect(countEnabledFields([a, b])).toBe(1);
  });

  it('counts enabled nested children', () => {
    const child1 = createFieldNode('street', 'string');
    const child2 = createFieldNode('city', 'string');
    child2.enabled = false;
    const parent = createFieldNode('address', 'object');
    parent.children = [child1, child2];

    // parent(enabled) + child1(enabled) = 2
    expect(countEnabledFields([parent])).toBe(2);
  });

  it('counts enabled fields inside arrayConfig.elementChildren', () => {
    const child = createFieldNode('name', 'string');
    const arr = createFieldNode('items', 'array');
    arr.arrayConfig = {
      minLength: 1,
      maxLength: 5,
      elementType: 'object',
      elementChildren: [child]
    };

    // arr(enabled) + child(enabled) = 2
    expect(countEnabledFields([arr])).toBe(2);
  });

  it('returns 0 for empty array', () => {
    expect(countEnabledFields([])).toBe(0);
  });

  it('handles deeply nested mixed tree', () => {
    const grandchild = createFieldNode('zip', 'string');
    const child = createFieldNode('location', 'object');
    child.children = [grandchild];
    const parent = createFieldNode('address', 'object');
    parent.children = [child];

    // parent + child + grandchild = 3
    expect(countEnabledFields([parent])).toBe(3);
  });
});
