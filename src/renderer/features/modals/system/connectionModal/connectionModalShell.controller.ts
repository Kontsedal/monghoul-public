/**
 * The connection modal's shell. It owns the Database type and one engine form under it:
 * `connectionModalController` for MongoDB, `postgresqlFormController` for PostgreSQL, the SQL
 * form with ClickHouse's engine, `sqliteFormController` for a SQLite file, and
 * `redisFormController` for Redis. The view renders the one modal around the form,
 * so a switch keeps the dialog and its focus.
 *
 * - **The choice.** Add lists the engines `providerProfiles.providers` answers. With one engine,
 *   the modal shows no Database type. Edit shows the profile's engine as fixed text: a profile
 *   does not change its engine.
 * - **The switch.** It keeps the name and the color only. When the user changed another field,
 *   the shell asks first; Cancel changes nothing. The old form goes with its draft and its typed
 *   secrets, so no credential reaches the other engine's fields.
 * - **The engines** are a list: `DATABASE_TYPES` names them, and the shell asks
 *   the list of forms, not a chain. An engine joins with a tuple entry, its form block and its
 *   name in the list.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { providerChoicesQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import type { MongoProfileView } from '@shared/providers/mongodb/mongoProfileInput';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import {
  CLICKHOUSE_PROVIDER_ID,
  MONGODB_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  type ProviderChoice,
  REDIS_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import { clickhouseFormController } from './clickhouse/clickhouseForm.controller';
import { connectionModalController } from './mongodb/connectionModal.controller';
import { postgresqlFormController } from './postgresql/postgresqlForm.controller';
import { redisFormController } from './redis/redisForm.controller';
import { sqliteFormController } from './sqlite/sqliteForm.controller';

/** The engines this modal has a form for, in the selector's order of the registry. */
const DATABASE_TYPES = [
  MONGODB_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  CLICKHOUSE_PROVIDER_ID,
  SQLITE_PROVIDER_ID,
  REDIS_PROVIDER_ID
] as const;

export type DatabaseType = (typeof DATABASE_TYPES)[number];

export type ConnectionModalShellProps = { modalId: string } & (
  | { mode: 'add' }
  | {
      mode: 'edit';
      profile:
        | MongoProfileView
        | PostgresqlProfileView
        | ClickhouseProfileView
        | SqliteProfileView
        | RedisProfileView;
      /** Open the form at a section: `filter` opens what the tree shows. */
      section?: 'filter';
    }
);

const isDatabaseType = (id: string): id is DatabaseType =>
  (DATABASE_TYPES as readonly string[]).includes(id);

/** What a Database type switch asks when the user changed a field. */
export const DISCARD_QUESTION = 'Change database type and discard these connection details?';

export const connectionModalShellController = defineController(
  (ctx, props: ConnectionModalShellProps) => {
    const { mode, modalId } = props;
    const edited = props.mode === 'edit' ? props.profile : undefined;
    const databaseType = signal<DatabaseType>(edited?.providerId ?? MONGODB_PROVIDER_ID);

    const providers = createQuery(ctx, providerChoicesQuery, { key: () => [] });
    /** The engines the selector lists: the registered ones this modal has a form for. */
    const choices = computed<ProviderChoice[]>(() =>
      (providers.data.value ?? []).filter((choice) => isDatabaseType(choice.id))
    );
    /** Add and Edit show the Database type only when the build registers more than one engine. */
    const showDatabaseType = computed(() => choices.value.length > 1);
    const databaseTypeName = computed(
      () =>
        choices.value.find((choice) => choice.id === databaseType.value)?.displayName ??
        databaseType.value
    );

    /** The name and color the next form starts with, after a switch. */
    let carry: { name: string; color: string } | undefined;
    /**
     * The user switched the Database type: the new form's selector takes the focus, so it does
     * not go to the new form's Name.
     */
    const switched = signal(false);

    const mongoForms = ctx.collection({
      source: computed(() => (databaseType.value === MONGODB_PROVIDER_ID ? ['form'] : [])),
      keyOf: (key: string) => key,
      factory: () => ({
        controller: connectionModalController,
        props: {
          mode,
          modalId,
          ...(edited?.providerId === MONGODB_PROVIDER_ID ? { profile: edited } : {}),
          ...(carry ? { carry } : {})
        }
      })
    });
    const postgresqlForms = ctx.collection({
      source: computed(() => (databaseType.value === POSTGRESQL_PROVIDER_ID ? ['form'] : [])),
      keyOf: (key: string) => key,
      factory: () => ({
        controller: postgresqlFormController,
        props: {
          mode,
          modalId,
          ...(edited?.providerId === POSTGRESQL_PROVIDER_ID ? { profile: edited } : {}),
          ...(carry ? { carry } : {})
        }
      })
    });
    // ClickHouse's form is the SQL form with ClickHouse's engine.
    const clickhouseForms = ctx.collection({
      source: computed(() => (databaseType.value === CLICKHOUSE_PROVIDER_ID ? ['form'] : [])),
      keyOf: (key: string) => key,
      factory: () => ({
        controller: clickhouseFormController,
        props: {
          mode,
          modalId,
          ...(edited?.providerId === CLICKHOUSE_PROVIDER_ID ? { profile: edited } : {}),
          ...(carry ? { carry } : {})
        }
      })
    });
    // SQLite's form is its own: a file, not a server.
    const sqliteForms = ctx.collection({
      source: computed(() => (databaseType.value === SQLITE_PROVIDER_ID ? ['form'] : [])),
      keyOf: (key: string) => key,
      factory: () => ({
        controller: sqliteFormController,
        props: {
          mode,
          modalId,
          ...(edited?.providerId === SQLITE_PROVIDER_ID ? { profile: edited } : {}),
          ...(carry ? { carry } : {})
        }
      })
    });
    // Redis's form is its own: the SQL form's draft is typed on SQL's fields.
    const redisForms = ctx.collection({
      source: computed(() => (databaseType.value === REDIS_PROVIDER_ID ? ['form'] : [])),
      keyOf: (key: string) => key,
      factory: () => ({
        controller: redisFormController,
        props: {
          mode,
          modalId,
          ...(edited?.providerId === REDIS_PROVIDER_ID ? { profile: edited } : {}),
          ...(carry ? { carry } : {})
        }
      })
    });
    const mongoForm = computed(() => mongoForms.items.value[0]?.api ?? null);
    const postgresqlForm = computed(() => postgresqlForms.items.value[0]?.api ?? null);
    const clickhouseForm = computed(() => clickhouseForms.items.value[0]?.api ?? null);
    const sqliteForm = computed(() => sqliteForms.items.value[0]?.api ?? null);
    const redisForm = computed(() => redisForms.items.value[0]?.api ?? null);
    /** Every engine's form signal; the one of the current Database type holds a form. */
    const forms = [mongoForm, postgresqlForm, clickhouseForm, sqliteForm, redisForm];
    /** A Test or a Save runs: the modal does not close on Escape or a backdrop click. */
    const isLoading = computed(() => forms.some((form) => form.value?.isLoading.value === true));
    /**
     * Escape and the header's close work. A MongoDB Test that waits for a sign-in in the browser
     * may be closed, and the form cancels the Test when it goes (MONGODB-OIDC).
     */
    const dismissable = computed(() => {
      const mongo = mongoForm.value;
      return mongo ? mongo.dismissable.value : !isLoading.value;
    });

    /**
     * Switches the engine form. The question comes only when a field other than the name and
     * the color changed; a busy form does not switch.
     */
    async function changeDatabaseType(next: string): Promise<void> {
      if (mode !== 'add' || !isDatabaseType(next) || next === databaseType.peek()) return;
      if (!choices.peek().some((choice) => choice.id === next)) return;
      const form = forms.map((one) => one.peek()).find((one) => one !== null);
      if (!form || form.isLoading.peek()) return;
      if (form.hasEngineChanges()) {
        const confirmed = await ctx.deps.confirm.ask({
          title: DISCARD_QUESTION,
          message:
            'The name and the color stay. The other fields, the passwords included, go back to the defaults.',
          confirmLabel: 'Change and discard',
          variant: 'danger'
        });
        if (!confirmed) return;
      }
      carry = form.carry();
      switched.set(true);
      databaseType.set(next);
    }

    return {
      mode,
      modalId,
      /** The form opens at what the tree shows (a tree row's Edit Hidden Objects). */
      openAtFilter: props.mode === 'edit' && props.section === 'filter',
      databaseType,
      choices,
      showDatabaseType,
      databaseTypeName,
      changeDatabaseType,
      switched,
      isLoading,
      dismissable,
      mongoForm,
      postgresqlForm,
      clickhouseForm,
      sqliteForm,
      redisForm
    };
  }
);
