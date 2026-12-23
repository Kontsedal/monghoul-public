/**
 * Olas controller for the rename-collection modal. Two-file shape — see the
 * shape note in `renamePanelModal.controller.ts`.
 */

import {
  type Ctx,
  computed,
  createField,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import {
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { adminProtection } from '@renderer/utils/writeProtection';
import { runSqlTreeAction } from '@renderer/workspace/providers/sql/sqlTreeActions';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhouseRenameProblem } from '@shared/providers/clickhouse/clickhouseTreeAction';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { sqlObjectNoun, sqlRenameProblem } from '@shared/providers/sql/sqlTreeAction';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { sqliteRenameProblem } from '@shared/providers/sqlite/sqliteTreeAction';

/** Letters, numbers, underscores, hyphens, dots. */
const VALID_NAME = /^[a-zA-Z0-9_.-]+$/;

export interface RenameCollectionModalProps {
  connectionId: string;
  connectionName: string;
  dbName: string;
  currentCollectionName: string;
  /**
   * A PostgreSQL table, view, materialized view or schema, or a ClickHouse
   * table, view, materialized view or dictionary, or a SQLite table: the name is
   * quoted, so any character is allowed; the sidecar builds and reviews the statement.
   */
  sql?: { locator: SqlRenameLocator };
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

/** An object a SQL rename names. */
type SqlRenameLocator = PostgresqlLocator | ClickhouseLocator | SqliteLocator;

/** The SQL branch's rename: the tree action, which toasts its own end. */
function sqlRenameController(
  ctx: Ctx,
  props: RenameCollectionModalProps & { sql: { locator: SqlRenameLocator } }
) {
  const { locator } = props.sql;
  const newCollectionName = createField<string>(ctx, props.currentCollectionName);
  const submitting = signal(false);
  const problem = computed(() => {
    const next = newCollectionName.value;
    if (locator.providerId === 'clickhouse') {
      return clickhouseRenameProblem(props.currentCollectionName, next);
    }
    if (locator.providerId === 'sqlite')
      return sqliteRenameProblem(props.currentCollectionName, next);
    return sqlRenameProblem(locator.kind, props.currentCollectionName, next);
  });
  const canRename = computed(() => problem.value === null);

  async function submit(): Promise<void> {
    const value = newCollectionName.value;
    if (problem.peek() !== null || submitting.peek()) return;
    submitting.set(true);
    try {
      const renamed = await runSqlTreeAction(ctx.deps, {
        connectionId: props.connectionId,
        action: 'rename',
        locator,
        newName: value
      });
      // A failure keeps the window open with the name, so the user can change it.
      if (renamed) ctx.deps.modals.close(props.modalId);
    } finally {
      submitting.set(false);
    }
  }

  return { newCollectionName, submitting, problem, canRename, submit };
}

export const renameCollectionModalController = defineController(
  (ctx, props: RenameCollectionModalProps) => {
    const shared = {
      connectionName: props.connectionName,
      dbName: props.dbName,
      currentCollectionName: props.currentCollectionName,
      close: () => ctx.deps.modals.close(props.modalId)
    };
    if (props.sql) {
      return {
        ...shared,
        ...sqlRenameController(ctx, { ...props, sql: props.sql }),
        /** The object's noun in the title and the labels: "Table", "Schema", ... */
        noun: sqlObjectNoun(props.sql.locator.kind),
        sqlKind: props.sql.locator.kind,
        /** The engine, for the length rule and the note. */
        sqlProvider: props.sql.locator.providerId
      };
    }
    const newCollectionName = createField<string>(ctx, props.currentCollectionName);
    const submitting = signal(false);

    const canRename = computed(() => {
      const value = newCollectionName.value.trim();
      return value !== '' && value !== props.currentCollectionName && VALID_NAME.test(value);
    });

    const rename = trpcMutation(ctx, ctx.deps.trpc.connectionTree.renameCollection, {
      name: 'connectionTree.renameCollection',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to rename collection'
    });

    /** Read at submit time only — see the note in `createIndexModal.controller.ts`. */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });

    async function submit(): Promise<void> {
      // TRIMMED, like the button's own gate, so " orders_v2" is renamed to "orders_v2" rather
      // than enabling the button and then failing the character check.
      const value = newCollectionName.value.trim();
      if (!value || value === props.currentCollectionName) {
        ctx.deps.toast.error('Please enter a different collection name');
        return;
      }
      if (!VALID_NAME.test(value)) {
        ctx.deps.toast.error(
          'Collection name can only contain letters, numbers, underscores, dots, and hyphens'
        );
        return;
      }

      // Asked BEFORE `submitting` goes true: a cancel here leaves the form exactly as it was,
      // rather than parking it in a submitting state it never leaves.
      const protection = adminProtection(
        connectionsSub.data.peek()?.find((c) => c.id === props.connectionId),
        props.dbName,
        props.currentCollectionName
      );
      if (protection.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Rename Collection',
          message: `Rename "${props.currentCollectionName}" to "${value}" anyway?`,
          confirmLabel: 'Rename Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      submitting.set(true);
      try {
        await rename.run({
          connectionId: props.connectionId,
          dbName: props.dbName,
          oldCollectionName: props.currentCollectionName,
          newCollectionName: value,
          bypassWriteProtection: protection.bypass
        });
        // Awaited before the toast + close, and olas's `invalidate()` resolves after the refetch,
        // so the tree shows the new name by the time the modal goes. The database's list and its
        // details are the catalog reads the write changed.
        await Promise.all([
          bindFor(ctx.deps.trpc, catalogListQuery).invalidate(props.connectionId, props.dbName),
          bindFor(ctx.deps.trpc, catalogDescriptionsQuery).invalidate(
            props.connectionId,
            props.dbName
          )
        ]);
        ctx.deps.toast.success(
          `Collection renamed from "${props.currentCollectionName}" to "${value}"`
        );
        ctx.deps.modals.close(props.modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      } finally {
        submitting.set(false);
      }
    }

    return {
      ...shared,
      newCollectionName,
      canRename,
      submitting,
      /** MongoDB's rule is the description; no problem text. */
      problem: computed((): string | null => null),
      submit,
      noun: 'Collection',
      sqlKind: undefined,
      sqlProvider: undefined
    };
  }
);
