import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { engineIconOf } from '@renderer/components/engineIcons';
import type { connectionModalShellController } from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { Select } from '@renderer/primitives/form/select';
import { FormField } from '@renderer/primitives/layout/formSection';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type { ReactNode } from 'react';
import { useConnectionModalBridge } from './mongodb/connectionModal.bridge';
import { ConnectionModalForm } from './mongodb/connectionModal.view';
import {
  type PostgresqlFormApi,
  usePostgresqlFormBridge
} from './postgresql/postgresqlForm.bridge';
import { PostgresqlForm } from './postgresql/postgresqlForm.view';
import { type RedisFormApi, useRedisFormBridge } from './redis/redisForm.bridge';
import { RedisForm } from './redis/redisForm.view';
import { type SqliteFormApi, useSqliteFormBridge } from './sqlite/sqliteForm.bridge';
import { SqliteForm } from './sqlite/sqliteForm.view';

type ShellApi = CtrlApi<typeof connectionModalShellController>;
type MongoFormApi = CtrlApi<typeof connectionModalController>;

/**
 * The connection modal: one `Modal` around the engine form the shell holds, so
 * a Database type switch keeps the dialog and its Escape claim. The new form mounts with its own
 * selector, which takes the focus after a switch; a first open focuses the name field.
 */
export function ConnectionModalShellView({ api }: { api: ShellApi }) {
  const mongoForm = useValue(api.mongoForm);
  const postgresqlForm = useValue(api.postgresqlForm);
  const clickhouseForm = useValue(api.clickhouseForm);
  const sqliteForm = useValue(api.sqliteForm);
  const redisForm = useValue(api.redisForm);
  const dismissable = useValue(api.dismissable);
  return (
    <Modal
      dismissable={dismissable}
      title={api.mode === 'add' ? 'Create Connection' : 'Edit Connection'}
      size="lg"
    >
      {mongoForm && (
        <MongoForm
          api={mongoForm}
          databaseType={<DatabaseTypeRow api={api} />}
          openAtFilter={api.openAtFilter}
        />
      )}
      {postgresqlForm && (
        <PostgresqlFormBound
          api={postgresqlForm}
          databaseType={<DatabaseTypeRow api={api} />}
          openAtFilter={api.openAtFilter}
        />
      )}
      {/* ClickHouse's form is the same SQL form view with ClickHouse's engine. */}
      {clickhouseForm && (
        <PostgresqlFormBound
          api={clickhouseForm}
          databaseType={<DatabaseTypeRow api={api} />}
          openAtFilter={api.openAtFilter}
        />
      )}
      {/* SQLite's form is its own: a file, not a server. */}
      {sqliteForm && (
        <SqliteFormBound api={sqliteForm} databaseType={<DatabaseTypeRow api={api} />} />
      )}
      {/* Redis's form is its own, with the SQL form's views. */}
      {redisForm && <RedisFormBound api={redisForm} databaseType={<DatabaseTypeRow api={api} />} />}
    </Modal>
  );
}

/** Split out so each bridge's hooks are never called conditionally. */
function MongoForm({
  api,
  databaseType,
  openAtFilter
}: {
  api: MongoFormApi;
  databaseType: ReactNode;
  openAtFilter: boolean;
}) {
  return (
    <ConnectionModalForm
      controller={useConnectionModalBridge(api)}
      databaseType={databaseType}
      openAtFilter={openAtFilter}
    />
  );
}

function PostgresqlFormBound({
  api,
  databaseType,
  openAtFilter
}: {
  api: PostgresqlFormApi;
  databaseType: ReactNode;
  openAtFilter: boolean;
}) {
  return (
    <PostgresqlForm
      model={usePostgresqlFormBridge(api)}
      databaseType={databaseType}
      openAtFilter={openAtFilter}
    />
  );
}

function SqliteFormBound({ api, databaseType }: { api: SqliteFormApi; databaseType: ReactNode }) {
  return <SqliteForm model={useSqliteFormBridge(api)} databaseType={databaseType} />;
}

function RedisFormBound({ api, databaseType }: { api: RedisFormApi; databaseType: ReactNode }) {
  return <RedisForm model={useRedisFormBridge(api)} databaseType={databaseType} />;
}

/** The engine's logo beside its name on Edit, where the type is fixed text. */
function EngineMark({ providerId }: { providerId: string }) {
  const Icon = engineIconOf(providerId);
  return <Icon size={14} aria-hidden="true" className="shrink-0 text-foreground-secondary" />;
}

/**
 * Database type: a selector on Add and fixed text on Edit, shown only when the build registers
 * more than one engine.
 */
function DatabaseTypeRow({ api }: { api: ShellApi }) {
  const show = useValue(api.showDatabaseType);
  const choices = useValue(api.choices);
  const databaseType = useValue(api.databaseType);
  const name = useValue(api.databaseTypeName);
  const switched = useValue(api.switched);
  if (!show) return null;
  return (
    <FormField label="Database Type">
      {api.mode === 'add' ? (
        <Select
          value={databaseType}
          onChange={(value) => void api.changeDatabaseType(value)}
          // Each engine with its logo.
          options={choices.map((choice) => ({
            value: choice.id,
            label: choice.displayName,
            icon: engineIconOf(choice.id)
          }))}
          // A switch mounts the new form: the focus stays on this selector, not the new Name.
          autoFocus={switched}
          aria-label="Database Type"
          data-testid="connection-database-type"
        />
      ) : (
        <span className="flex items-center gap-1.5 text-sm" data-testid="connection-database-type">
          <EngineMark providerId={databaseType} />
          {name}
        </span>
      )}
    </FormField>
  );
}
