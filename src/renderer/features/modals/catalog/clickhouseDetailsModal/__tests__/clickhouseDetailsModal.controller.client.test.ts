import { createTestController } from '@kontsedal/olas-core/testing';
import type { ClickhouseObjectLocator } from '@renderer/data/queries/catalog/clickhouseCatalog';
import { clickhouseDetailsModalController } from '@renderer/features/modals/catalog/clickhouseDetailsModal/clickhouseDetailsModal.controller';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import { describe, expect, it, vi } from 'vitest';

/**
 * The ClickHouse details window's controller: the SQL details controller with ClickHouse's
 * describe, its backtick-quoted name and its Browse, which every object has. A Browse opens the
 * object's draft and closes the window; an open draft of the object is reused.
 */

const LOCATOR: ClickhouseObjectLocator = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'dictionary',
  database: 'events',
  name: 'user`names'
};

const DESCRIPTION = {
  providerId: 'clickhouse',
  locator: LOCATOR,
  kind: 'dictionary',
  observedAt: 1,
  engine: 'Dictionary',
  engineFull: 'Dictionary',
  comment: '',
  keys: { partition: '', sorting: '', primary: '', sampling: '' },
  totalRows: null,
  totalBytes: null,
  columns: [],
  skipIndexes: { state: 'available', rows: [] },
  projections: { state: 'available', rows: [] },
  dictionary: { state: 'available', rows: [] },
  definition: { text: 'CREATE DICTIONARY …', truncated: false },
  browse: { sql: 'SELECT * FROM `events`.`user\\`names` LIMIT 100' }
} as unknown as ClickhouseObjectDescription;

function setup(tabs: Record<string, unknown> = {}) {
  const describe = vi.fn(async (_input: unknown) => DESCRIPTION);
  const created: unknown[] = [];
  const copied: string[] = [];
  const deps = {
    trpc: {
      providerCatalog: { describe: { query: describe } },
      workspace: { get: { query: async () => ({ tabs }) } },
      tabs: { setActive: { mutate: vi.fn(async () => undefined) } },
      providerTabs: {
        create: {
          mutate: async (vars: unknown) => {
            created.push(vars);
            return { id: 'd1' };
          }
        }
      },
      providerProfiles: {
        list: {
          query: async () => [
            {
              id: 'ch1',
              providerId: 'clickhouse',
              name: 'Events',
              color: null,
              sortOrder: 0,
              configRevision: 2,
              availability: 'available'
            }
          ]
        }
      }
    },
    clipboard: { writeText: async (text: string) => copied.push(text) },
    toast: { success: vi.fn(), error: vi.fn() },
    modals: { close: vi.fn() },
    editorBuffer: { requestFocus: vi.fn() },
    platform: { focusWindow: vi.fn() }
  };
  const c = createTestController(clickhouseDetailsModalController, {
    deps: deps as never,
    props: { connectionId: 'ch1', connectionName: 'Events', locator: LOCATOR, modalId: 'm1' }
  });
  return { c, deps, describe, created, copied };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("the ClickHouse details window's controller", () => {
  it('reads the description of ClickHouse with the profile revision; the kind and the name', async () => {
    const { c, describe } = setup();
    await settle();
    expect(describe).toHaveBeenCalledWith(
      // The Details window's read writes one catalog row.
      { connectionId: 'ch1', providerId: 'clickhouse', locator: LOCATOR, log: true },
      expect.anything()
    );
    expect(c.api.kindLabel).toBe('Dictionary');
    expect(c.api.name.peek()).toBe('`events`.`user\\`names`');
    expect(c.api.description.peek()).toBe(DESCRIPTION);
    expect(c.api.browse.peek()).toEqual({ state: 'available' });
    c.dispose();
  });

  it('Browse opens the draft of the object and closes the window', async () => {
    const { c, deps, created } = setup();
    await settle();
    c.api.openBrowse();
    await settle();
    expect(created).toEqual([{ connectionId: 'ch1', browse: LOCATOR, format: true }]);
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it("Browse opens a new draft also when the object's draft is open", async () => {
    const { c, created, deps } = setup({
      t1: {
        id: 't1',
        type: 'provider-query',
        connectionId: 'ch1',
        originResource: LOCATOR
      }
    });
    await settle();
    c.api.openBrowse();
    await settle();
    expect(created).toHaveLength(1);
    expect(deps.editorBuffer.requestFocus).not.toHaveBeenCalledWith('t1');
    c.dispose();
  });

  it('Copy writes the backtick-quoted name', async () => {
    const { c, copied } = setup();
    await settle();
    c.api.copyName();
    await settle();
    expect(copied).toEqual(['`events`.`user\\`names`']);
    c.dispose();
  });
});
