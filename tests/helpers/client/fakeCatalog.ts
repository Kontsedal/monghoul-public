/**
 * The providerCatalog routes, answered from a test's nested connection tree.
 *
 * A suite keeps its fixture (`databases` → `collections` → `sizeStats`, `indexes`, `schema`,
 * `validation`) and adds these routes beside it. They answer from the same tree, as the story
 * world does (`.storybook/fixtures/catalogFromTree.ts`).
 */
import { vi } from 'vitest';
import {
  type CatalogParentInput,
  cachedResourcesFrom,
  descriptionFrom,
  descriptionsFrom,
  listingFrom,
  profilesFrom
} from '../../../.storybook/fixtures/catalogFromTree';

/**
 * Each answer reads the tree after one microtask, so a suite may seed its tree right after it
 * builds the controller, as it seeds `connectionTree.get`.
 */
const later = async <T>(read: () => T): Promise<T> => {
  await Promise.resolve();
  return read();
};

/** The four catalog reads as a `trpc.providerCatalog` fake: `{ listChildren: { query } }`, … */
export function fakeCatalogRoutes(tree: () => unknown) {
  return {
    listChildren: {
      query: vi.fn((input: CatalogParentInput) => later(() => listingFrom(tree(), input)))
    },
    describeChildren: {
      query: vi.fn((input: CatalogParentInput) => later(() => descriptionsFrom(tree(), input)))
    },
    describe: {
      query: vi.fn((input: Parameters<typeof descriptionFrom>[1]) =>
        later(() => descriptionFrom(tree(), input))
      )
    },
    listCachedResources: {
      query: vi.fn((input: Parameters<typeof cachedResourcesFrom>[1]) =>
        later(() => cachedResourcesFrom(tree(), input))
      )
    },
    // The SQL catalog cache's databases: the fake tree holds MongoDB's only.
    listCachedDatabases: { query: vi.fn(() => later(() => [])) }
  };
}

/** The same reads for `createFakeTrpc`'s `answers` map, keyed by procedure path. */
export function catalogAnswers(tree: () => unknown): [string, unknown][] {
  return [
    [
      'providerCatalog.listChildren',
      (input: CatalogParentInput) => later(() => listingFrom(tree(), input))
    ],
    [
      'providerCatalog.describeChildren',
      (input: CatalogParentInput) => later(() => descriptionsFrom(tree(), input))
    ],
    [
      'providerCatalog.describe',
      (input: Parameters<typeof descriptionFrom>[1]) => later(() => descriptionFrom(tree(), input))
    ],
    [
      'providerCatalog.listCachedResources',
      (input: Parameters<typeof cachedResourcesFrom>[1]) =>
        later(() => cachedResourcesFrom(tree(), input))
    ]
  ];
}

/**
 * The catalog routes answered from the rows the fake's own profile routes serve
 * (`fakeProfileRoutes`) when they are called, so a suite that swaps its rows mid-test needs nothing
 * more. Pass the fake's `trpc` object; the rows are read at call time.
 */
export function catalogFromTreeRoute(trpc: unknown) {
  const tree = async () =>
    (trpc as { providerProfiles: { rows: () => unknown } }).providerProfiles.rows();
  return {
    listChildren: {
      query: vi.fn(async (input: CatalogParentInput) => listingFrom(await tree(), input))
    },
    describeChildren: {
      query: vi.fn(async (input: CatalogParentInput) => descriptionsFrom(await tree(), input))
    },
    describe: {
      query: vi.fn(async (input: Parameters<typeof descriptionFrom>[1]) =>
        descriptionFrom(await tree(), input)
      )
    },
    listCachedResources: {
      query: vi.fn(async (input: Parameters<typeof cachedResourcesFrom>[1]) =>
        cachedResourcesFrom(await tree(), input)
      )
    }
  };
}

export { profilesFrom };
