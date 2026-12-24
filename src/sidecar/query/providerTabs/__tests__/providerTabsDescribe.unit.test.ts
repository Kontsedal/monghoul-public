import { describe, expect, it } from 'bun:test';
import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlParameterTypes } from '@shared/providers/sql/sqlParameterTypes';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import {
  createSqlProviders,
  type SqlProviderAdapter
} from '@sidecar/providers/sql/run/sqlProviders';
import { createProviderTabsRouter } from '@sidecar/query/providerTabs/providerTabs';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * `providerTabs.describeParameters` against a fake adapter: the text comes from the input, the
 * connection, database and schema from the saved draft, and the draft does not change. An engine
 * with no describe answers `none`.
 */

const saved: SqlRequest = {
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'sales',
  text: 'SELECT $1',
  // An assistant's positional value: the describe neither reads nor changes it.
  parameters: [{ typeOid: null, text: '42' }]
};

function build(describeParameters?: SqlProviderAdapter['describeParameters']) {
  const asked: unknown[] = [];
  const saves: unknown[] = [];
  const adapter: SqlProviderAdapter = {
    providerId: 'postgresql',
    displayName: 'PostgreSQL',
    requestSchema: postgresqlRequestSchema,
    ...(describeParameters
      ? {
          describeParameters: async (input, signal) => {
            asked.push(input);
            return describeParameters(input, signal);
          }
        }
      : {})
  };
  const tab = {
    id: 'tab-1',
    type: 'provider-query',
    connectionId: 'pg-1',
    providerId: 'postgresql',
    request: saved,
    requestRevision: 3
  };
  const caller = createCallerFactory(
    createProviderTabsRouter({
      workspaceModel: {
        getTab: async () => tab,
        saveProviderRequest: async (...args: unknown[]) => {
          saves.push(args);
        }
      } as never,
      providerOf: async () => 'postgresql',
      sqlProviders: createSqlProviders([adapter])
    })
  )({});
  return { caller, asked, saves, tab };
}

const DESCRIBED: SqlParameterTypes = {
  state: 'described',
  types: { '1': { type: 'integer', base: 'integer', category: 'N' } },
  unknown: {}
};

describe('providerTabs.describeParameters', () => {
  it("asks the engine with the window's text and the draft's target; the draft stays", async () => {
    const { caller, asked, saves, tab } = build(async () => ({ ...DESCRIBED, revision: 7 }));
    const answer = await caller.describeParameters({
      tabId: 'tab-1',
      text: 'SELECT $1 + 1'
    });
    // The answer names the target it read and its revision.
    expect(answer).toEqual({
      ...DESCRIBED,
      target: { connectionId: 'pg-1', revision: 7, database: 'shop', schema: 'sales' }
    });
    expect(asked).toEqual([
      { connectionId: 'pg-1', database: 'shop', schema: 'sales', text: 'SELECT $1 + 1' }
    ]);
    expect(saves).toEqual([]);
    expect(tab.request).toBe(saved);
    expect(tab.request.parameters).toEqual([{ typeOid: null, text: '42' }]);
  });

  it('an engine with no describe answers none, and asks nothing', async () => {
    const { caller } = build();
    expect(await caller.describeParameters({ tabId: 'tab-1', text: 'SELECT {a:UInt8}' })).toEqual({
      state: 'none',
      reason: 'engine',
      target: { connectionId: 'pg-1', revision: null, database: 'shop', schema: 'sales' }
    });
  });

  it('refuses a text over the source limit before the engine', async () => {
    const { caller, asked } = build(async () => ({ ...DESCRIBED, revision: 7 }));
    const error = await rejection(
      caller.describeParameters({ tabId: 'tab-1', text: 'x'.repeat(SQL_SOURCE_BYTES + 1) })
    );
    expect((error as { code?: string }).code).toBe('BAD_REQUEST');
    expect(asked).toEqual([]);
  });
});
