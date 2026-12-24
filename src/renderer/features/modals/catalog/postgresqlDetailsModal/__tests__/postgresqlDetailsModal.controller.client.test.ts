import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { postgresqlDetailsModalController } from '@renderer/features/modals/catalog/postgresqlDetailsModal/postgresqlDetailsModal.controller';
import type { PostgresqlSchemaObjectLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { describe, expect, it, vi } from 'vitest';

/**
 * The PostgreSQL details modal's states: the description, a refused, a missing and a failed read,
 * Refresh asking again, the name Copy writes, the revision in the read's key and the password
 * prompt.
 */

const LOCATOR: PostgresqlSchemaObjectLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'function',
  database: 'shop',
  schema: 'sales',
  name: 'area',
  inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
};

function setup(
  answer: () => Promise<unknown>,
  options: {
    password?: string | null;
    createFails?: boolean;
    locator?: PostgresqlSchemaObjectLocator;
    profileGone?: boolean;
    ddl?: () => Promise<unknown>;
  } = {}
) {
  const describe = vi.fn((_input: unknown) => answer());
  const ddl = vi.fn((_input: unknown) =>
    (options.ddl ?? (async () => ({ text: 'CREATE TABLE t ();', truncated: false })))()
  );
  const copied: string[] = [];
  const created: unknown[] = [];
  const profile = { revision: 3 };
  const passwords: Array<{ password: string; configRevision: number }> = [];
  const prompt = { ask: vi.fn(async () => options.password ?? null) };
  const deps = {
    trpc: {
      providerCatalog: { describe: { query: describe }, ddl: { query: ddl } },
      workspace: { get: { query: async () => ({ tabs: {} }) } },
      providerTabs: {
        create: {
          mutate: async (vars: unknown) => {
            if (options.createFails) throw new Error('This relation has no column.');
            created.push(vars);
            return { id: 'd1' };
          }
        }
      },
      providerProfiles: {
        list: {
          query: async () =>
            options.profileGone
              ? []
              : [
                  {
                    id: 'pg1',
                    providerId: 'postgresql',
                    name: 'Analytics',
                    color: null,
                    sortOrder: 0,
                    configRevision: profile.revision,
                    availability: 'available'
                  }
                ]
        },
        setSessionPassword: {
          mutate: async (input: { password: string; configRevision: number }) => {
            passwords.push({ password: input.password, configRevision: input.configRevision });
          }
        }
      }
    },
    clipboard: { writeText: async (text: string) => copied.push(text) },
    toast: { success: vi.fn(), error: vi.fn() },
    modals: { close: vi.fn() },
    editorBuffer: { requestFocus: vi.fn() },
    passwordPrompt: prompt
  };
  const c = createTestController(postgresqlDetailsModalController, {
    deps: deps as never,
    props: {
      connectionId: 'pg1',
      connectionName: 'A',
      locator: options.locator ?? LOCATOR,
      modalId: 'm1'
    }
  });
  return {
    c,
    describe,
    ddl,
    copied,
    profile,
    prompt,
    passwords,
    created,
    close: deps.modals.close
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const refusal = (appCode: string) => Object.assign(new Error(appCode), { data: { appCode } });

const TABLE: PostgresqlSchemaObjectLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
};

describe('the CREATE text', () => {
  it('a table reads it after its description, and Copy writes it', async () => {
    let release: (value: unknown) => void = () => {};
    const { c, ddl, copied } = setup(() => new Promise((resolve) => (release = resolve)), {
      locator: TABLE
    });
    await settle();
    expect(c.api.hasDdl).toBe(true);
    // Not before the description: a refused object fails once, there.
    expect(ddl).not.toHaveBeenCalled();
    release({ providerId: 'postgresql', kind: 'table', columns: [] });
    await settle();
    expect(c.api.ddl.peek()).toEqual({ text: 'CREATE TABLE t ();', truncated: false });
    c.api.copyDdl();
    await settle();
    expect(copied).toEqual(['CREATE TABLE t ();']);
    c.dispose();
  });

  it('a refused CREATE read is its own problem; a function has no CREATE section', async () => {
    const refused = setup(async () => ({ providerId: 'postgresql', kind: 'table' }), {
      locator: TABLE,
      ddl: async () => {
        throw new Error('permission denied');
      }
    });
    await settle();
    expect(refused.c.api.ddlProblem.peek()).toBe('permission denied');
    expect(refused.c.api.problem.peek()).toBeNull();
    refused.c.dispose();
    const routine = setup(async () => ({ providerId: 'postgresql', kind: 'function' }));
    await settle();
    expect(routine.c.api.hasDdl).toBe(false);
    expect(routine.ddl).not.toHaveBeenCalled();
    routine.c.dispose();
  });
});

describe('the details modal', () => {
  it('reads the description; the name is the locator form; Refresh asks again', async () => {
    const { c, describe, copied } = setup(async () => ({
      providerId: 'postgresql',
      kind: 'function',
      signature: 'integer'
    }));
    await settle();
    expect(c.api.description.peek()).toMatchObject({ kind: 'function' });
    // The pin and the object copy the same exact text.
    expect(c.api.name.peek()).toBe('"sales"."area"("pg_catalog"."int4")');
    c.api.copyName();
    await settle();
    expect(copied).toEqual(['"sales"."area"("pg_catalog"."int4")']);
    c.api.refresh();
    await settle();
    expect(describe).toHaveBeenCalledTimes(2);
    // The Details window's read writes one catalog row.
    expect(describe.mock.calls[0]?.[0]).toEqual({
      connectionId: 'pg1',
      providerId: 'postgresql',
      locator: LOCATOR,
      log: true
    });
    c.dispose();
  });

  it('a refused, a missing and a failed read are distinct problems', async () => {
    for (const [code, kind] of [
      ['CATALOG_ACCESS_DENIED', 'denied'],
      ['CATALOG_NOT_FOUND', 'missing'],
      ['INTERNAL', 'error']
    ] as const) {
      const { c } = setup(async () => {
        throw refusal(code);
      });
      await settle();
      expect(c.api.problem.peek()?.kind, code).toBe(kind);
      c.dispose();
    }
  });

  it('an answer read before a profile edit does not show after it', async () => {
    let release: (value: unknown) => void = () => {};
    const answers = [
      new Promise((resolve) => {
        release = resolve;
      }),
      Promise.resolve({ providerId: 'postgresql', kind: 'function', signature: 'new' })
    ];
    const { c, describe, profile } = setup(() => answers.shift() as Promise<unknown>);
    await settle();
    expect(describe).toHaveBeenCalledTimes(1);
    profile.revision = 4;
    await providerProfilesListQuery.invalidate();
    await settle();
    expect(describe).toHaveBeenCalledTimes(2);
    release({ providerId: 'postgresql', kind: 'function', signature: 'old' });
    await settle();
    expect(c.api.description.peek()).toMatchObject({ signature: 'new' });
    c.dispose();
  });

  it('a read that needs a password asks once, holds it, and reads again', async () => {
    let first = true;
    const { c, describe, prompt, passwords } = setup(
      async () => {
        if (first) {
          first = false;
          throw Object.assign(new Error('PASSWORD_REQUIRED'), { data: { code: 'UNAUTHORIZED' } });
        }
        return { providerId: 'postgresql', kind: 'function', signature: 'integer' };
      },
      { password: 'pw' }
    );
    await settle();
    expect(prompt.ask).toHaveBeenCalledTimes(1);
    expect(passwords).toEqual([{ password: 'pw', configRevision: 3 }]);
    expect(describe).toHaveBeenCalledTimes(2);
    expect(c.api.problem.peek()).toBeNull();
    expect(c.api.description.peek()).toMatchObject({ kind: 'function' });
    c.dispose();
  });

  it('a cancelled prompt shows Password needed, and Retry asks again', async () => {
    const { c, prompt } = setup(async () => {
      throw Object.assign(new Error('PASSWORD_REQUIRED'), { data: { code: 'UNAUTHORIZED' } });
    });
    await settle();
    expect(prompt.ask).toHaveBeenCalledTimes(1);
    expect(c.api.problem.peek()?.kind).toBe('password');
    c.api.refresh();
    await settle();
    expect(prompt.ask).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('while the profile list loads, the connection is not called gone', async () => {
    let finish!: (rows: unknown[]) => void;
    const pending = new Promise<unknown[]>((resolve) => {
      finish = resolve;
    });
    const read = vi.fn(async () => ({}));
    const c = createTestController(postgresqlDetailsModalController, {
      deps: {
        trpc: {
          providerProfiles: { list: { query: () => pending } },
          providerCatalog: { describe: { query: read } }
        }
      } as never,
      props: { connectionId: 'pg1', connectionName: 'A', locator: LOCATOR, modalId: 'm1' }
    });
    await settle();
    expect(c.api.problem.peek()).toBeNull();
    finish([]);
    await settle();
    expect(c.api.problem.peek()?.kind).toBe('connection');
    expect(read).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a profile the list no longer holds reads nothing and says the connection is gone', async () => {
    const { c, describe } = setup(async () => ({ providerId: 'postgresql', kind: 'function' }), {
      profileGone: true
    });
    await settle();
    expect(describe).not.toHaveBeenCalled();
    expect(c.api.problem.peek()?.kind).toBe('connection');
    c.dispose();
  });

  it('Browse opens a draft and closes the modal only when Browse is available', async () => {
    const orders: PostgresqlSchemaObjectLocator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'sales',
      name: 'orders'
    };
    const table = (browse: unknown) => async () => ({
      providerId: 'postgresql',
      kind: 'table',
      browse
    });
    const refused = setup(table({ state: 'unavailable', reason: 'No readable column' }), {
      locator: orders
    });
    await settle();
    refused.c.api.openBrowse();
    await settle();
    expect(refused.created).toEqual([]);
    expect(refused.close).not.toHaveBeenCalled();
    refused.c.dispose();

    const shown = setup(table({ state: 'available', sql: 'SELECT 1', ordered: true }), {
      locator: orders
    });
    await settle();
    shown.c.api.openBrowse();
    await settle();
    expect(shown.created).toEqual([{ connectionId: 'pg1', browse: orders, format: true }]);
    expect(shown.close).toHaveBeenCalledWith('m1');
    shown.c.dispose();

    // A Browse the server refuses keeps the modal open.
    const failed = setup(table({ state: 'available', sql: 'SELECT 1', ordered: true }), {
      locator: orders,
      createFails: true
    });
    await settle();
    failed.c.api.openBrowse();
    await settle();
    expect(failed.close).not.toHaveBeenCalled();
    failed.c.dispose();
  });
});
