/**
 * The export or copy database modal. The collection list is a `computed` over this controller's own
 * read, so the derivations (`selectedCollections`, `allSelected`, `filteredCollections`) read it
 * directly. Selection is stored as exclusions: "all selected" is the empty state, no seeding effect
 * is needed, and a collection that appears late arrives checked.
 */
import {
  computed,
  createField,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { anyProfileName, connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { sqlExportTablesQuery } from '@renderer/data/queries/sqlExportTables';
import { adminProtection } from '@renderer/utils/writeProtection';
import { longTask } from '@renderer/workspace/longTask';
import type {
  ExportDatabaseModalProps,
  ExportFormat,
  ExportMode
} from './exportDatabaseModal.types';

export type ExportDatabaseControllerProps = ExportDatabaseModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/**
 * A schema's or a table's part of a SQL row's label: quoted when it holds a dot, a quote or white
 * space, so schema `a.b` with table `c` and schema `a` with table `b.c` never share a label, and the
 * selection, keyed by the label, keeps them apart.
 */
export function labelPart(name: string): string {
  return /[."\s]/.test(name) ? `"${name.replaceAll('"', '""')}"` : name;
}

export const exportDatabaseController = defineController(
  (ctx, props: ExportDatabaseControllerProps) => {
    const { connectionId, dbName, prefillTarget, modalId, sql } = props;

    const mode = signal<ExportMode>(prefillTarget ? 'database' : 'files');
    const format = signal<ExportFormat>('json');
    const dirPath = createField<string>(ctx, '');
    /** The grant the host's directory dialog got for `dirPath`. */
    const dirGrant = signal('');
    const targetConnectionId = createField<string>(
      ctx,
      prefillTarget?.connectionId ?? connectionId
    );
    const targetDbName = createField<string>(ctx, prefillTarget?.dbName ?? `${dbName}_copy`);
    const collectionSearch = createField<string>(ctx, '');

    /**
     * Two projections over `profilesQuery`: this modal's own connection label for the
     * breadcrumb, and every connection as a copy-target option.
     */
    const { connections, connectionName: mongoName } = connectionRead(ctx, connectionId);
    // A SQL database's profile is no MongoDB profile: its name comes from every engine's.
    const connectionName = sql ? anyProfileName(ctx, connectionId) : mongoName;
    const connectionOptions = computed(
      () => connections.value?.map((c) => ({ value: c.id, label: c.name })) ?? []
    );

    /**
     * The exported database's collection names, sorted — see note 1 at the top of this file.
     * `.sort()` is safe on the `map`'s fresh array, and the whole `computed` only re-runs when the
     * tree's identity changes (`structuralShare` keeps it stable across equal refetches).
     */
    const collectionsSub = createQuery(ctx, catalogListQuery, {
      key: (): [string, string | null] => [connectionId, dbName],
      enabled: () => !sql
    });
    /**
     * A SQL database's tables: a fresh read on the server. A row's name is
     * `schema.table` in PostgreSQL and the table's name in ClickHouse.
     */
    const sqlTablesSub = createQuery(ctx, sqlExportTablesQuery, {
      key: (): [string, string] => [connectionId, dbName],
      enabled: () => sql !== undefined
    });
    const sqlRows = computed(() =>
      (sqlTablesSub.data.value?.tables ?? []).map((table) => ({
        ...table,
        label:
          table.schema === null ? table.name : `${labelPart(table.schema)}.${labelPart(table.name)}`
      }))
    );
    const sqlKinds = computed(
      () =>
        new Map(
          sqlRows.value
            .filter((row) => row.kind !== 'table')
            .map((row) => [row.label, row.kind.replace('-', ' ')])
        )
    );
    const availableCollections = computed<string[]>(() =>
      sql
        ? sqlRows.value.map((row) => row.label)
        : (collectionsSub.data.value?.items.map((c) => c.name).sort() ?? [])
    );
    /** What the user has unchecked — see note 2. Empty means "export everything". */
    const excluded = signal<ReadonlySet<string>>(new Set<string>());
    /**
     * The views the user has checked: a SQL view starts unchecked, because it runs its query for
     * every row it exports.
     */
    const includedViews = signal<ReadonlySet<string>>(new Set<string>());

    const selectedCollections = computed(
      () =>
        new Set(
          availableCollections.value.filter((name) =>
            sqlKinds.value.has(name) ? includedViews.value.has(name) : !excluded.value.has(name)
          )
        )
    );

    const allSelected = computed(() => {
      const total = availableCollections.value.length;
      return total > 0 && selectedCollections.value.size === total;
    });

    const filteredCollections = computed(() => {
      const term = collectionSearch.value.trim().toLowerCase();
      if (term === '') return availableCollections.value;
      return availableCollections.value.filter((name) => name.toLowerCase().includes(term));
    });

    const canExport = computed(() => {
      if (selectedCollections.value.size === 0) return false;
      return mode.value === 'files' ? dirPath.value !== '' : targetDbName.value !== '';
    });

    const exportToFiles = createMutation(ctx, {
      id: 'connectionTree.exportDatabase',
      mutate: (
        vars: {
          connectionId: string;
          dbName: string;
          grant: string;
          operationId: string;
          format: 'json' | 'csv';
          collections: string[] | undefined;
        },
        { signal }
      ) => ctx.deps.trpc.connectionTree.exportDatabase.mutate(vars, { signal })
    });

    const exportSqlDatabase = createMutation(ctx, {
      id: 'sqlExport.exportDatabase',
      mutate: (
        vars: Parameters<typeof ctx.deps.trpc.sqlExport.exportDatabase.mutate>[0],
        { signal }
      ) => ctx.deps.trpc.sqlExport.exportDatabase.mutate(vars, { signal })
    });

    const duplicate = createMutation(ctx, {
      id: 'connectionTree.duplicateDatabase',
      mutate: (
        vars: {
          sourceConnectionId: string;
          sourceDbName: string;
          targetConnectionId: string;
          targetDbName: string;
          operationId: string;
          collections: string[] | undefined;
          bypassWriteProtection?: true;
        },
        { signal }
      ) => ctx.deps.trpc.connectionTree.duplicateDatabase.mutate(vars, { signal })
    });

    const task = longTask(ctx, {
      onClose: () => ctx.deps.modals.close(modalId)
    });

    function toggleCollection(name: string): void {
      const list = sqlKinds.peek().has(name) ? includedViews : excluded;
      list.update((prev) => {
        const next = new Set(prev);
        if (!next.delete(name)) next.add(name);
        return next;
      });
    }

    async function browseDirectory(): Promise<void> {
      const selected = await ctx.deps.dialog.openDirectoryGrant();
      if (selected === null) return;
      dirPath.set(selected.path);
      dirGrant.set(selected.grant);
    }

    /**
     * A cover disposes this controller, and the dispose aborts a request in flight while the job
     * it started runs on in the operations footer. The catch then says nothing: no false failure.
     */
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    async function handleExport(): Promise<void> {
      if (mode.value === 'files' && (dirPath.value === '' || dirGrant.value === '')) {
        ctx.deps.toast.error('Please select a directory to export to');
        return;
      }
      if (mode.value === 'database' && targetDbName.value === '') {
        ctx.deps.toast.error('Please enter a target database name');
        return;
      }

      /*
       * The TARGET's write protection, asked before anything starts, as in the copy modal.
       * Database-wide, so no collection name: any configured collection filter covers a
       * whole-database write (`isProtectedTarget` fails safe there).
       *
       * The SOURCE is never asked about. This duplicates a database; it does not touch the one
       * it read.
       */
      let bypassProtection: true | undefined;
      if (mode.value === 'database') {
        const target = connections.peek()?.find((c) => c.id === targetConnectionId.value);
        const protection = adminProtection(target, targetDbName.value);
        if (protection.bypass) {
          const confirmed = await ctx.deps.confirm.ask({
            title: 'Copy Into a Protected Database',
            message: `Duplicating "${dbName}" into "${targetDbName.value}" writes to it. Continue anyway?`,
            confirmLabel: 'Copy Anyway',
            cancelLabel: 'Cancel',
            ...protection.confirmProps
          });
          if (!confirmed) return;
          bypassProtection = true;
        }
      }

      const operationId = task.start('Starting export...');
      // Omitted entirely when everything is selected, so the server exports the database as it
      // stands rather than a snapshot of the names we saw.
      const collections = allSelected.value ? undefined : [...selectedCollections.value];

      try {
        if (sql) {
          // The SQL list always goes as chosen: its views start unchecked.
          const byLabel = new Map(sqlRows.peek().map((row) => [row.label, row]));
          await exportSqlDatabase.run({
            connectionId,
            database: dbName,
            grant: dirGrant.value,
            operationId,
            format: format.value,
            tables: [...selectedCollections.peek()].flatMap((label) => {
              const row = byLabel.get(label);
              return row ? [{ schema: row.schema, name: row.name }] : [];
            })
          });
          return;
        }
        if (mode.value === 'files') {
          await exportToFiles.run({
            connectionId,
            dbName,
            grant: dirGrant.value,
            operationId,
            // MongoDB's window offers no Excel, so its format is JSON or CSV.
            format: format.value === 'xlsx' ? 'json' : format.value,
            collections
          });
        } else {
          await duplicate.run({
            sourceConnectionId: connectionId,
            sourceDbName: dbName,
            targetConnectionId: targetConnectionId.value,
            targetDbName: targetDbName.value,
            operationId,
            collections,
            ...(bypassProtection ? { bypassWriteProtection: bypassProtection } : {})
          });
        }
      } catch (err) {
        if (disposed) return;
        ctx.deps.log.error('Database export failed', err);
        ctx.deps.toast.error('Export failed', { detail: errorMessage(err, 'Unknown error') });
        // Modal stays open so the target or selection can be corrected.
        task.reset();
      }
    }

    return {
      prefillTarget,
      connectionId,
      connectionName,
      connectionOptions,
      dbName,
      modalId,
      sqlEngine: sql?.providerId ?? null,
      sqlKinds,
      tablesCapped: computed(() => sqlTablesSub.data.value?.capped ?? false),

      mode,
      format,
      /** Excel is for a SQL database only: a pick of it on MongoDB changes nothing. */
      chooseFormat: (value: ExportFormat) => {
        if (value === 'xlsx' && !sql) return;
        format.set(value);
      },
      dirPath,
      targetConnectionId,
      targetDbName,
      collectionSearch,

      availableCollections,
      selectedCollections,
      filteredCollections,
      allSelected,
      toggleCollection,
      selectAll: () => {
        excluded.set(new Set<string>());
        includedViews.set(new Set(sqlKinds.value.keys()));
      },
      deselectAll: () => {
        excluded.set(new Set(availableCollections.value));
        includedViews.set(new Set<string>());
      },

      canExport,
      isExporting: task.isRunning,
      exportProgress: task.progress,
      cancel: task.cancel,
      browseDirectory,
      handleExport,
      closeModal: (id: string) => ctx.deps.modals.close(id)
    };
  }
);
