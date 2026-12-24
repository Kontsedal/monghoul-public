import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { FieldNode } from '@shared/types';
import { generateArrayFromConfig } from '@sidecar/dataTransfer/generate/dataGenerator';
import { MongoClient } from 'mongodb';

/**
 * Generated GeoJSON, against a real 2dsphere index.
 *
 * This is the half no unit test can pin. `closeRing` is easy to assert on its own (the array is
 * one longer and the last element equals the first), and that assertion is true of a ring Mongo
 * would still refuse. What matters is whether the index takes the document, and only a server can
 * answer that.
 *
 * A Polygon needs a closed ring: two positions and no closure fail every insert with `Loop is not
 * closed`. The measurement behind the ring's shape, 60 inserts each against mongo 8:
 *
 * | ring                                  | accepted |
 * |---------------------------------------|----------|
 * | 2 positions, unclosed                 | 0 / 60   |
 * | 3 random vertices + the repeat        | 60 / 60  |
 * | 5 random vertices + the repeat        | 22 / 60  |
 *
 * Three vertices is therefore not caution, it is the answer: a triangle CANNOT self-intersect,
 * and past three the random vertices cross their own edges most of the time. The five-vertex row
 * is deliberately NOT a test case here: a two-thirds failure rate is not something to assert on,
 * and it is why five vertices is not the design.
 *
 * WHICH geometry gets which nesting is decided in the renderer
 * (`generateDataModal.helpers.ts`, pinned in `generateDataModal.helpers.client.test.ts`) and cannot be
 * imported here, because bun does not resolve `@renderer`. The configs below are that function's
 * output, restated; if the two drift, this file goes green while the app stays broken, so the
 * renderer test asserts the same numbers and says so.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_geo_generation_test';

type ArrayConfig = NonNullable<FieldNode['arrayConfig']>;

const position = (): ArrayConfig => ({
  minLength: 2,
  maxLength: 2,
  elementType: 'number',
  elementValueConfig: { mode: 'range', numberRange: { min: -90, max: 90, decimals: 6 } }
});

const wrap = (inner: ArrayConfig): ArrayConfig => ({
  minLength: 1,
  maxLength: 1,
  elementType: 'array',
  nestedArrayConfig: inner
});

const line = (): ArrayConfig => ({
  minLength: 2,
  maxLength: 2,
  elementType: 'array',
  nestedArrayConfig: position()
});

const ring = (): ArrayConfig => ({
  minLength: 3,
  maxLength: 3,
  elementType: 'array',
  closeRing: true,
  nestedArrayConfig: position()
});

const GEOMETRIES: Array<[string, () => ArrayConfig]> = [
  ['Point', position],
  ['MultiPoint', line],
  ['LineString', line],
  ['MultiLineString', () => wrap(line())],
  ['Polygon', () => wrap(ring())],
  ['MultiPolygon', () => wrap(wrap(ring()))]
];

describe('generated GeoJSON is accepted by a 2dsphere index', () => {
  let client: MongoClient;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client.db(DB).dropDatabase();
  });

  afterAll(async () => {
    await client.db(DB).dropDatabase();
    await client.close();
  });

  for (const [geometry, config] of GEOMETRIES) {
    it(`inserts 25 generated ${geometry} documents`, async () => {
      const col = client.db(DB).collection(geometry);
      await col.createIndex({ geometry: '2dsphere' });

      // 25 rather than 1: the vertices are random, so a shape that is only USUALLY valid passes a
      // single insert. This is the case that would have caught the five-vertex ring.
      const docs = Array.from({ length: 25 }, () => ({
        geometry: { type: geometry, coordinates: generateArrayFromConfig(config()) }
      }));

      await col.insertMany(docs);
      expect(await col.countDocuments()).toBe(25);
    });
  }

  /** The defect, stated as a test — this is exactly what the tree produced for a Polygon. */
  it('refuses the unclosed two-position ring that used to be generated', async () => {
    const col = client.db(DB).collection('polygon_unclosed');
    await col.createIndex({ geometry: '2dsphere' });

    const refused = await col
      .insertOne({ geometry: { type: 'Polygon', coordinates: generateArrayFromConfig(line()) } })
      .then(
        () => null,
        (error: unknown) => (error as Error).message
      );

    expect(refused).toContain('geo keys');
    expect(await col.countDocuments()).toBe(0);
  });

  /** A ring reaches Mongo with FOUR positions from a three-vertex draw. */
  it('closes the ring the server sees, not just the config', () => {
    const coordinates = generateArrayFromConfig(wrap(ring())) as number[][][];
    const only = coordinates[0]!;

    expect(only).toHaveLength(4);
    expect(only[3]).toEqual(only[0]!);
  });
});
