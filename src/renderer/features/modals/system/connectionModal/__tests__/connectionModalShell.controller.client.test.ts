import { createTestController } from '@kontsedal/olas-core/testing';
import { providerChoicesQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  type ConnectionModalShellProps,
  connectionModalShellController,
  DISCARD_QUESTION
} from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import type { ProviderChoice } from '@shared/providers/providerTypes';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import { describe, expect, it, vi } from 'vitest';

/**
 * The connection modal's shell: the Database type, the engine form under it, and the switch that
 * keeps the name and the color only.
 */

const BOTH: ProviderChoice[] = [
  { id: 'mongodb', displayName: 'MongoDB' },
  { id: 'postgresql', displayName: 'PostgreSQL' }
];
const MONGO_ONLY: ProviderChoice[] = [{ id: 'mongodb', displayName: 'MongoDB' }];

const PG_VIEW: PostgresqlProfileView = {
  id: 'pg-1',
  providerId: 'postgresql',
  availability: 'available',
  configRevision: 1,
  name: 'Analytics',
  color: null,
  config: {
    version: 1,
    host: 'localhost',
    port: 5432,
    database: 'postgres',
    username: 'ann',
    tls: { mode: 'disable' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'none', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: false,
  credentialsRequired: true
};

function mount(
  props: Partial<ConnectionModalShellProps> = {},
  opts: { choices?: ProviderChoice[]; confirm?: boolean } = {}
) {
  const choices = opts.choices ?? BOTH;
  const confirm = { ask: vi.fn(async () => opts.confirm ?? true) };
  const deps = {
    trpc: {
      providerProfiles: {
        providers: { query: vi.fn(async () => choices) },
        list: { query: async () => [] },
        // A Test that never answers: the form stays busy.
        test: { mutate: vi.fn(() => new Promise(() => {})) }
      },
      operations: { cancelTask: { mutate: vi.fn() } },
      uiState: {
        getProviderState: {
          query: vi.fn(async () => ({ tree: DEFAULT_POSTGRESQL_TREE, navigation: null }))
        },
        setProviderTree: { mutate: vi.fn(async () => undefined) }
      },
      providerCatalog: {
        listCachedResources: {
          query: vi.fn(async () => ({ providerId: 'postgresql', items: [], nextCursor: null }))
        }
      }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm,
    dialog: { openFile: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    events: createAppEvents()
  };
  const c = createTestController(connectionModalShellController, {
    deps: deps as never,
    props: { mode: 'add', modalId: 'modal-1', ...props } as ConnectionModalShellProps
  });
  providerChoicesQuery.setData(() => choices);
  return { c, confirm };
}

describe('the Database type', () => {
  it('Add lists both engines and starts on MongoDB', () => {
    const { c } = mount();
    expect(c.api.showDatabaseType.value).toBe(true);
    expect(c.api.choices.value.map((choice) => choice.id)).toEqual(['mongodb', 'postgresql']);
    expect(c.api.databaseType.value).toBe('mongodb');
    expect(c.api.mongoForm.value).not.toBeNull();
    expect(c.api.postgresqlForm.value).toBeNull();
  });

  it('a build with one engine shows no Database type', () => {
    const { c } = mount({}, { choices: MONGO_ONLY });
    expect(c.api.showDatabaseType.value).toBe(false);
  });

  it('Edit opens the profile engine and does not switch', async () => {
    const { c } = mount({ mode: 'edit', profile: PG_VIEW });
    expect(c.api.databaseType.value).toBe('postgresql');
    expect(c.api.databaseTypeName.value).toBe('PostgreSQL');
    expect(c.api.postgresqlForm.value?.draft.value.username).toBe('ann');
    await c.api.changeDatabaseType('mongodb');
    expect(c.api.databaseType.value).toBe('postgresql');
  });
});

describe('the switch', () => {
  it('with only the name and color changed it asks nothing and keeps them', async () => {
    const { c, confirm } = mount();
    c.api.mongoForm.value!.name.set('Mine');
    c.api.mongoForm.value!.color.set('#ff0000');
    await c.api.changeDatabaseType('postgresql');
    expect(confirm.ask).not.toHaveBeenCalled();
    expect(c.api.mongoForm.value).toBeNull();
    expect(c.api.postgresqlForm.value!.draft.value).toMatchObject({
      name: 'Mine',
      color: '#ff0000',
      host: 'localhost',
      port: '5432',
      password: ''
    });
  });

  it('a switch back to MongoDB keeps the name and the color typed in the PostgreSQL form', async () => {
    const { c } = mount();
    await c.api.changeDatabaseType('postgresql');
    c.api.postgresqlForm.value!.update({ name: 'Mine', color: '#00ff00' });
    await c.api.changeDatabaseType('mongodb');
    expect(c.api.postgresqlForm.value).toBeNull();
    expect(c.api.mongoForm.value!.name.value).toBe('Mine');
    expect(c.api.mongoForm.value!.color.value).toBe('#00ff00');
  });

  it('a changed field asks first; Cancel keeps the form as it was', async () => {
    const { c, confirm } = mount({}, { confirm: false });
    const form = c.api.mongoForm.value!;
    form.uri.set('mongodb://other:27017');
    await c.api.changeDatabaseType('postgresql');
    expect(confirm.ask).toHaveBeenCalledWith(expect.objectContaining({ title: DISCARD_QUESTION }));
    expect(c.api.databaseType.value).toBe('mongodb');
    expect(c.api.mongoForm.value).toBe(form);
    expect(form.uri.value).toBe('mongodb://other:27017');
  });

  it('a confirmed switch discards the typed password: no secret reaches the other engine', async () => {
    const { c } = mount();
    c.api.mongoForm.value!.password.set('mongo-secret');
    await c.api.changeDatabaseType('postgresql');
    const pg = c.api.postgresqlForm.value!;
    expect(JSON.stringify(pg.draft.value)).not.toContain('mongo-secret');
    pg.update({ password: 'pg-secret', username: 'ann' });
    await c.api.changeDatabaseType('mongodb');
    expect(c.api.mongoForm.value!.password.value).toBe('');
    expect(c.api.mongoForm.value!.uri.value).not.toContain('pg-secret');
  });

  it('a busy form does not switch', async () => {
    const { c } = mount();
    await c.api.changeDatabaseType('postgresql');
    const pg = c.api.postgresqlForm.value!;
    pg.update({ username: 'ann' });
    void pg.testConnection();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(c.api.isLoading.value).toBe(true);
    expect(c.api.dismissable.value).toBe(false);
    await c.api.changeDatabaseType('mongodb');
    expect(c.api.databaseType.value).toBe('postgresql');
  });

  it("a MongoDB form answers for itself whether the modal may close (OIDC's sign-in wait)", async () => {
    const { c } = mount();
    const mongo = c.api.mongoForm.value!;
    expect(c.api.dismissable.value).toBe(true);
    mongo.connectionMode.set('form');
    mongo.host.set('db.example.com');
    void mongo.handleTestConnection();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mongo.dismissable.value).toBe(false);
    expect(c.api.dismissable.value).toBe(false);
  });

  it('an engine the build does not list is refused', async () => {
    const { c } = mount();
    await c.api.changeDatabaseType('redis');
    expect(c.api.databaseType.value).toBe('mongodb');
    c.dispose();
    const release = mount({}, { choices: MONGO_ONLY });
    await release.c.api.changeDatabaseType('postgresql');
    expect(release.c.api.databaseType.value).toBe('mongodb');
  });
});

describe('ClickHouse in the Database type', () => {
  const THREE: ProviderChoice[] = [
    { id: 'mongodb', displayName: 'MongoDB' },
    { id: 'postgresql', displayName: 'PostgreSQL' },
    { id: 'clickhouse', displayName: 'ClickHouse' }
  ];

  it('a registered ClickHouse is a choice, and a switch mounts its SQL form', async () => {
    const { c } = mount({}, { choices: THREE });
    expect(c.api.choices.value.map((choice) => choice.id)).toEqual([
      'mongodb',
      'postgresql',
      'clickhouse'
    ]);
    await c.api.changeDatabaseType('clickhouse');
    expect(c.api.databaseType.value).toBe('clickhouse');
    expect(c.api.mongoForm.value).toBeNull();
    expect(c.api.postgresqlForm.value).toBeNull();
    expect(c.api.clickhouseForm.value?.providerId).toBe('clickhouse');
    expect(c.api.databaseTypeName.value).toBe('ClickHouse');
  });
});

describe('the engines as a list', () => {
  const WITH_OTHERS: ProviderChoice[] = [
    { id: 'mongodb', displayName: 'MongoDB' },
    { id: 'sqlite', displayName: 'SQLite' },
    // A registered engine this modal has no form for is no choice.
    { id: 'kv-test', displayName: 'Key-value test' },
    { id: 'redis', displayName: 'Redis' }
  ];

  it('lists only the engines with a form, and switches away from the last form in the list', async () => {
    const { c } = mount({}, { choices: WITH_OTHERS });
    expect(c.api.choices.value.map((choice) => choice.id)).toEqual(['mongodb', 'sqlite', 'redis']);
    await c.api.changeDatabaseType('kv-test');
    expect(c.api.databaseType.value).toBe('mongodb');
    await c.api.changeDatabaseType('redis');
    expect(c.api.redisForm.value).not.toBeNull();
    // The switch finds the Redis form, the list's last, and leaves it for MongoDB's.
    await c.api.changeDatabaseType('mongodb');
    expect(c.api.databaseType.value).toBe('mongodb');
    expect(c.api.redisForm.value).toBeNull();
    expect(c.api.isLoading.value).toBe(false);
  });
});
