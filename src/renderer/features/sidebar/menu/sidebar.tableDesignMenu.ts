/**
 * The table dialogs' menu rows, one action set for the three SQL engines: Create
 * Table, Add Column, Create Index, Create Table Like This, Copy as and the Maintenance rows. A row
 * turns its tree target into a design target; the dialog or the run does the rest. The rows and
 * the sections they sit in are in each engine's menu (`sidebar.*Menu.ts`).
 *
 * A maintenance row runs at once, because the row names the command and asks nothing it does not
 * need to: the review asks only for its reasons (OPTIMIZE ... DEDUPLICATE) or on a write-protected
 * connection. A run that takes more than a second shows a toast with Stop, and its end replaces it.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { noteOf } from '@renderer/features/modals/sql/tableDesignDialog';
import { readTableFacts } from '@renderer/features/modals/sql/tableFacts';
import {
  cancelSqlDesignAction,
  designVerb,
  runSqlDesignAction
} from '@renderer/workspace/providers/sql/sqlDesignActions';
import { type CopyVerb, copyStatement } from '@shared/providers/sql/tableDesign/copyStatements';
import { designTableName } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  DesignTarget,
  MaintenanceDesign,
  TableTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { nanoid } from 'nanoid';
import type { ContextMenuTarget } from '../sidebar.targets';

type Of<K extends ContextMenuTarget['type']> = Extract<ContextMenuTarget, { type: K }>;

/** A row where a new table goes: a PostgreSQL schema or database, a ClickHouse database, a SQLite file. */
export type CreateTableMenuTarget = Of<
  'postgresqlSchema' | 'postgresqlDatabase' | 'clickhouseDatabase' | 'sqliteRoot'
>;

/** A table row of the tree. */
export type TableMenuTarget = Of<'postgresqlObject' | 'clickhouseObject' | 'sqliteObject'>;

/** The maintenance commands a row runs. */
export type MaintenanceVerb =
  'analyze' | 'vacuum' | 'vacuum-analyze' | 'optimize' | 'optimize-final' | 'optimize-deduplicate';

/** What the table dialogs' rows do. */
export interface TableDesignMenuActions {
  createTable(target: CreateTableMenuTarget): void;
  addColumn(target: TableMenuTarget): void;
  createIndex(target: TableMenuTarget): void;
  createTableLike(target: TableMenuTarget): void;
  maintenance(target: TableMenuTarget, verb: MaintenanceVerb): void;
  /** A relation's SELECT, or a table's INSERT or UPDATE, to the clipboard. */
  copyAs(target: TableMenuTarget, verb: CopyVerb): void;
}

/** A table row's design target. */
export function tableTargetOf(target: TableMenuTarget): TableTarget {
  const { locator } = target;
  if (locator.providerId === 'sqlite') return { providerId: 'sqlite', table: locator.name };
  if (locator.providerId === 'clickhouse') {
    return { providerId: 'clickhouse', database: locator.database, table: locator.name };
  }
  return {
    providerId: 'postgresql',
    database: locator.database,
    schema: locator.schema,
    table: 'name' in locator ? locator.name : ''
  };
}

/**
 * Where a new table goes from a parent row. A PostgreSQL database's row names no schema, so the
 * dialog starts in `public` and offers the others.
 */
export function createTargetOf(target: CreateTableMenuTarget): DesignTarget {
  switch (target.type) {
    case 'postgresqlSchema':
      return {
        providerId: 'postgresql',
        database: target.locator.database,
        schema: target.locator.schema
      };
    case 'postgresqlDatabase':
      return { providerId: 'postgresql', database: target.locator.database, schema: 'public' };
    case 'clickhouseDatabase':
      return { providerId: 'clickhouse', database: target.locator.database };
    default:
      return { providerId: 'sqlite' };
  }
}

/** The design target of a new table beside `table`: its schema or database. */
function designTargetOf(table: TableTarget): DesignTarget {
  if (table.providerId === 'postgresql') {
    return { providerId: 'postgresql', database: table.database, schema: table.schema };
  }
  if (table.providerId === 'clickhouse') {
    return { providerId: 'clickhouse', database: table.database };
  }
  return { providerId: 'sqlite' };
}

export function maintenanceDesign(target: TableTarget, verb: MaintenanceVerb): MaintenanceDesign {
  switch (verb) {
    case 'analyze':
      return { action: 'analyze', target };
    case 'vacuum':
      return { action: 'vacuum', target };
    case 'vacuum-analyze':
      return { action: 'vacuum', target, analyze: true };
    case 'optimize':
      return { action: 'optimize', target };
    case 'optimize-final':
      return { action: 'optimize', target, final: true };
    default:
      return { action: 'optimize', target, final: true, deduplicate: true };
  }
}

/** "Vacuuming", "Analyzing", "Optimizing": the start toast's verb. */
function runningVerb(design: MaintenanceDesign): string {
  if (design.action === 'analyze') return 'Analyzing';
  if (design.action === 'vacuum') return 'Vacuuming';
  return 'Optimizing';
}

/** "Vacuumed", "Analyzed", "Optimized": the end toast's verb. */
function doneVerb(design: MaintenanceDesign): string {
  if (design.action === 'analyze') return 'Analyzed';
  if (design.action === 'vacuum') return 'Vacuumed';
  return 'Optimized';
}

/** "2.4 s", "350 ms". */
function took(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** How long a maintenance run waits before its start toast shows. */
export const MAINTENANCE_TOAST_DELAY_MS = 1000;

export function createTableDesignMenu(
  ctx: Ctx,
  collaborators: {
    profileName: (connectionId: string) => string;
    closeMenu: () => void;
  }
): TableDesignMenuActions {
  const { profileName, closeMenu } = collaborators;

  /** What a copy leaves out, by engine, for the note at the top of the dialog. */
  const NOT_COPIED = {
    postgresql: 'the rows, indexes, foreign keys, checks and triggers',
    sqlite: 'the rows, indexes, foreign keys, checks and triggers',
    clickhouse: 'the rows, skip indexes, projections, TTL, the sampling key and the settings'
  } as const;

  async function openLike(target: TableMenuTarget): Promise<void> {
    const table = tableTargetOf(target);
    let facts: Awaited<ReturnType<typeof readTableFacts>>;
    try {
      facts = await readTableFacts(ctx.deps, target.connectionId, target.configRevision, table);
    } catch (error) {
      ctx.deps.toast.error(`Could not read ${table.table}`, {
        detail: error instanceof Error ? error.message : String(error)
      });
      return;
    }
    ctx.deps.modals.openRegistry('sql-create-table', {
      connectionId: target.connectionId,
      connectionName: profileName(target.connectionId),
      target: designTargetOf(table),
      like: {
        sourceName: designTableName({ action: 'analyze', target: table }),
        columns: facts.columns,
        options: facts.options,
        notCopied:
          table.providerId === 'clickhouse' && (facts.engine ?? '').startsWith('Replicated')
            ? `${NOT_COPIED.clickhouse}. The copy is not replicated: it takes ${facts.options.engine}`
            : NOT_COPIED[table.providerId],
        generated: facts.generated
      }
    });
  }

  async function runMaintenance(target: TableMenuTarget, verb: MaintenanceVerb): Promise<void> {
    const design = maintenanceDesign(tableTargetOf(target), verb);
    const name = designTableName(design);
    const operationId = nanoid();
    const key = `table-maintenance-${operationId}`;
    let started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The toast waits for the statement to go out, so it never shows behind the confirm.
    const onExecute = () => {
      // The retry after an expired token sends again: the first send's timer goes.
      if (timer !== undefined) clearTimeout(timer);
      started = performance.now();
      timer = setTimeout(() => {
        ctx.deps.toast.info(`${runningVerb(design)} ${name}`, {
          key,
          action: {
            label: 'Stop',
            onClick: () => cancelSqlDesignAction(ctx.deps, operationId)
          }
        });
      }, MAINTENANCE_TOAST_DELAY_MS);
    };
    const outcome = await runSqlDesignAction(ctx.deps, target.connectionId, design, operationId, {
      onExecute
    });
    if (timer !== undefined) clearTimeout(timer);
    if (outcome.status === 'declined') {
      ctx.deps.toast.dismiss?.(key);
      return;
    }
    if (outcome.status === 'success') {
      ctx.deps.toast.success(
        `${doneVerb(design)} ${name} in ${took(performance.now() - started)}`,
        {
          key
        }
      );
      return;
    }
    const note = noteOf(outcome);
    if (note.tone === 'warning') {
      ctx.deps.toast.warning(`${designVerb(design)} of ${name} did not finish`, {
        key,
        detail: note.message
      });
      return;
    }
    ctx.deps.toast.error(`${designVerb(design)} of ${name} did not finish`, {
      key,
      detail: note.message
    });
  }

  async function copyAs(target: TableMenuTarget, verb: CopyVerb): Promise<void> {
    const table = tableTargetOf(target);
    const kind = target.locator.kind;
    const relation =
      kind === 'view' || kind === 'materialized-view' || kind === 'foreign-table' ? kind : 'table';
    let text: string | null;
    try {
      const facts = await readTableFacts(
        ctx.deps,
        target.connectionId,
        target.configRevision,
        table,
        relation
      );
      text = copyStatement(table, facts.copyColumns, verb);
    } catch (error) {
      ctx.deps.toast.error(`Could not read ${table.table}`, {
        detail: error instanceof Error ? error.message : String(error)
      });
      return;
    }
    if (text === null) {
      ctx.deps.toast.info(`${table.table} has no column to put in an ${verb.toUpperCase()}`);
      return;
    }
    await ctx.deps.clipboard
      .writeText(text)
      .then(() => ctx.deps.toast.success(`Copied the ${verb.toUpperCase()} statement`))
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }

  return {
    copyAs(target, verb) {
      closeMenu();
      void copyAs(target, verb);
    },
    createTable(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('sql-create-table', {
        connectionId: target.connectionId,
        connectionName: profileName(target.connectionId),
        target: createTargetOf(target)
      });
    },
    addColumn(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('sql-add-column', {
        connectionId: target.connectionId,
        connectionName: profileName(target.connectionId),
        configRevision: target.configRevision,
        target: tableTargetOf(target)
      });
    },
    createIndex(target) {
      closeMenu();
      const table = tableTargetOf(target);
      ctx.deps.modals.openRegistry('create-index', {
        connectionId: target.connectionId,
        connectionName: profileName(target.connectionId),
        dbName: table.providerId === 'sqlite' ? 'main' : table.database,
        collectionName: table.table,
        sql: {
          target: table,
          configRevision: target.configRevision,
          relation: target.locator.kind === 'materialized-view' ? 'materialized-view' : 'table'
        }
      });
    },
    createTableLike(target) {
      closeMenu();
      void openLike(target);
    },
    maintenance(target, verb) {
      closeMenu();
      void runMaintenance(target, verb);
    }
  };
}
