/**
 * The SQL part of the generate window: MongoDB's window through an adapter, as
 * `importIntoCollectionModal.sql.ts` sits beside the import's controller. It reads the table and
 * its generation facts (`sqlGenerate.describe`) and seeds the field tree from the columns, one
 * top-level field per column. A column fixes the name and the type; the window offers the
 * column's sources (the generator, Count up, a parent row) and locks a column the generator does
 * not write.
 *
 * The preview asks `sqlGenerate.preview` for rows as text cells and shows them as objects keyed by
 * column. Start asks the review first (`sqlGenerate.prepare`); MongoDB's confirm shows only for a
 * reason or a write-protected connection, and the token goes with `sqlGenerate.start` in every
 * case. `generateProblem`, which the sidecar asks again, keeps Generate off and says why.
 *
 * While the review runs (`starting`), the fields and the sources do not change, as in MongoDB's
 * window while a run goes. A window closed during the review aborts it and starts
 * nothing. A table that changed since the window read it keeps Generate off and clears the
 * preview.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { getSuggestedFakerMethods } from '@renderer/features/modals/dataTransfer/fakerMappings';
import type { LongTaskHandle } from '@renderer/workspace/longTask';
import { sqlWriteProtection } from '@renderer/workspace/providers/sql/sqlWriteConfirm';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  compoundParentKeyOf,
  compoundParentNullText,
  defaultFieldsOf,
  type FakerSuggestion,
  GENERATE_TABLE_CHANGED_TEXT,
  generateNotes,
  generateProblem,
  type SqlGenerateColumn,
  type SqlGenerateField,
  type SqlGenerateSource,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { NUMBER_KINDS } from '@shared/providers/sql/sqlGenerateTypes';
import type { FieldNode } from '@shared/types';
import type { SqlGenerateRowInfo } from './generateDataModal.types';

/** The labels of the sources a column offers. */
export const SOURCE_LABELS: Record<SqlGenerateSource, string> = {
  value: 'Generator',
  sequence: 'Count up',
  parent: 'Parent row'
};

/**
 * A Faker method by the column's NAME only, from the window's name map: a column called `email`
 * gets `internet.email`. A name the map does not know gets nothing, so the shared default stays.
 */
export const suggestByName: FakerSuggestion = (column) => {
  const named = getSuggestedFakerMethods('string', column)[0];
  const typeOnly = getSuggestedFakerMethods('string')[0];
  if (!named || !typeOnly) return undefined;
  if (named.category === typeOnly.category && named.method === typeOnly.method) return undefined;
  return { category: named.category, method: named.method };
};

/** The table's name as the window shows it. */
export const shownNameOf = (locator: BrowseLocator) =>
  locator.providerId === 'postgresql'
    ? `${locator.schema}.${locator.name}`
    : locator.providerId === 'sqlite'
      ? locator.name
      : `${locator.database}.${locator.name}`;

/** The chips of a column: what the catalog says about it, short. */
export function chipsOf(
  column: SqlGenerateColumn,
  engine: SqlGenerateTable['engine'],
  table: SqlGenerateTable
) {
  const chips: string[] = [];
  if (column.inKey) chips.push(engine === 'clickhouse' ? 'Sorting key' : 'Primary key');
  else if (column.unique) chips.push('Unique');
  const key = table.foreignKeys.find((k) => k.name === column.foreignKey);
  if (key) chips.push(`Foreign key to ${key.parent.schema}.${key.parent.name}`);
  if (column.refusal === null && !column.nullable && !column.hasDefault) chips.push('Required');
  if (column.refusal === null && column.hasDefault) chips.push('Default');
  return chips;
}

/** The sources a column offers: its generator, a count up for a number, a parent row for a key. */
export function sourcesOf(column: SqlGenerateColumn): SqlGenerateSource[] {
  const sources: SqlGenerateSource[] = ['value'];
  if (NUMBER_KINDS.has(column.value.kind)) sources.push('sequence');
  if (column.foreignKey !== null) sources.push('parent');
  return sources;
}

/** Why a column cannot take a value, or null: its refusal, or a type the generator does not write. */
export function lockOf(column: SqlGenerateColumn): string | null {
  if (column.refusal !== null) return column.refusal;
  if (column.value.kind === 'unsupported') {
    return `Monghoul cannot generate ${column.type}. The column takes NULL or its default.`;
  }
  return null;
}

/** Why a column's null percent stays 0, beside the NOT NULL lock: a compound foreign key's tuple. */
export function nullLockReasonOf(
  table: SqlGenerateTable,
  column: SqlGenerateColumn,
  source: SqlGenerateSource
): string | null {
  if (!column.nullable) return null;
  const key = compoundParentKeyOf(table, column, source);
  return key === null ? null : compoundParentNullText(key.name);
}

/** Everything that changes the preview's rows: the fields with their sources, and the table. */
export interface SqlPreviewInput {
  fields: SqlGenerateField[];
  fingerprint: string;
}

export function sqlGeneratePart(
  ctx: Ctx,
  input: {
    connectionId: string;
    locator: BrowseLocator;
    /** Sets a field's null percent to 0, when a new source locks it. */
    clearNull: (nodeId: string) => void;
    /** The sources an earlier controller of the window kept across a cover. */
    restoredSources?: readonly (readonly [string, SqlGenerateSource])[] | undefined;
  }
) {
  const { connectionId, locator } = input;
  const description = signal<{ table: SqlGenerateTable } | null>(null);
  const loadError = signal<string | null>(null);
  const loading = signal(true);
  /** The user's source per column; a column not here keeps its default. */
  const sourceOverrides = signal<ReadonlyMap<string, SqlGenerateSource>>(
    new Map(input.restoredSources ?? [])
  );
  /** Start's review and confirm are open: a second click starts nothing. */
  const starting = signal(false);
  /** The sidecar refused the table because it changed since `describe`. */
  const tableChanged = signal(false);

  let disposed = false;
  /** The review in flight; the window's close aborts it. */
  let review: AbortController | null = null;
  ctx.onDispose(() => {
    disposed = true;
    review?.abort();
  });
  void (async () => {
    try {
      const answer = await ctx.deps.trpc.sqlGenerate.describe.mutate({ connectionId, locator });
      if (!disposed) description.set({ table: answer.table });
    } catch (error) {
      if (!disposed) loadError.set(errorMessage(error, 'Could not read the table.'));
    } finally {
      if (!disposed) loading.set(false);
    }
  })();

  const table = computed(() => description.value?.table ?? null);

  /** The default fields with the window's name map, read once a description arrives. */
  const defaults = computed<SqlGenerateField[]>(() => {
    const read = table.value;
    return read ? defaultFieldsOf(read, suggestByName) : [];
  });

  /** The seed tree: one node per column, in table order. */
  const seedFields = computed<FieldNode[]>(() => defaults.value.map((field) => field.node));

  const columnOfNode = computed(
    () => new Map(defaults.value.map((field) => [field.node.id, field.column]))
  );

  const sourceOf = (column: string): SqlGenerateSource =>
    sourceOverrides.value.get(column) ??
    defaults.value.find((field) => field.column === column)?.source ??
    'value';

  /** The fields the routes take, from the window's tree. */
  function fieldsOf(nodes: readonly FieldNode[]): SqlGenerateField[] {
    const columns = columnOfNode.value;
    return nodes.flatMap((node) => {
      const column = columns.get(node.id);
      return column === undefined ? [] : [{ column, source: sourceOf(column), node }];
    });
  }

  /** A new source for a column. Nothing changes while the review runs. */
  function setSource(nodeId: string, source: SqlGenerateSource): void {
    if (starting.peek()) return;
    const column = columnOfNode.peek().get(nodeId);
    if (column === undefined) return;
    sourceOverrides.set(new Map([...sourceOverrides.peek(), [column, source]]));
    const read = table.peek();
    const found = read?.columns.find((c) => c.name === column);
    if (read && found && nullLockReasonOf(read, found, source) !== null) input.clearNull(nodeId);
  }

  /** What the view shows beside each top-level row, keyed by node id. */
  const rows = computed<Record<string, SqlGenerateRowInfo>>(() => {
    const read = table.value;
    if (!read) return {};
    const info: Record<string, SqlGenerateRowInfo> = {};
    for (const field of defaults.value) {
      const column = read.columns.find((c) => c.name === field.column);
      if (!column) continue;
      const source = sourceOf(column.name);
      const nullLockReason = nullLockReasonOf(read, column, source);
      info[field.node.id] = {
        column: column.name,
        typeText: column.type,
        chips: chipsOf(column, read.engine, read),
        locked: lockOf(column),
        nullLocked: !column.nullable || nullLockReason !== null,
        nullLockReason,
        source,
        sources: sourcesOf(column).map((value) => ({ value, label: SOURCE_LABELS[value] }))
      };
    }
    return info;
  });

  /** Why these fields cannot generate `count` rows, or null; the sidecar asks it again. */
  const problemOf = (nodes: readonly FieldNode[], count: number): string | null => {
    const read = table.value;
    if (!read) return null;
    if (tableChanged.value) return GENERATE_TABLE_CHANGED_TEXT;
    return generateProblem(read, fieldsOf(nodes), count);
  };

  const notesOf = (nodes: readonly FieldNode[]): string[] => {
    const read = table.value;
    return read ? generateNotes(read, fieldsOf(nodes)) : [];
  };

  /** The preview's input: the controller debounces it and keys the preview on it. */
  const previewInputOf = (nodes: readonly FieldNode[]): SqlPreviewInput => ({
    fields: fieldsOf(nodes),
    fingerprint: table.value?.fingerprint ?? ''
  });

  /** Why the preview's input cannot generate `count` rows, or null. */
  const previewProblemOf = (preview: SqlPreviewInput, count: number): string | null => {
    const read = table.peek();
    if (!read) return null;
    if (tableChanged.peek()) return GENERATE_TABLE_CHANGED_TEXT;
    return generateProblem(read, preview.fields, count);
  };

  /** Two rows as objects keyed by column, the text cells as the writer takes them. */
  async function previewRows(
    preview: SqlPreviewInput,
    count: number,
    abort: AbortSignal
  ): Promise<unknown[]> {
    const answer = await ctx.deps.trpc.sqlGenerate.preview.mutate(
      { connectionId, locator, fields: preview.fields, count },
      { signal: abort }
    );
    return answer.rows.map((row) =>
      Object.fromEntries(answer.columns.map((column, at) => [column, row[at] ?? null]))
    );
  }

  /** A refusal of `prepare` or `start` because the table changed: Generate stays off. */
  function noteRefusal(error: unknown): void {
    if (errorMessage(error, '') === GENERATE_TABLE_CHANGED_TEXT) tableChanged.set(true);
  }

  /** The review, the confirm when it has a reason or write protection, then the run. */
  async function start(
    task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>,
    nodes: ReadSignal<FieldNode[]>,
    count: number
  ): Promise<void> {
    if (starting.peek() || disposed) return;
    starting.set(true);
    try {
      await startOnce(task, fieldsOf(nodes.peek()), count);
    } finally {
      if (!disposed) starting.set(false);
    }
  }

  async function startOnce(
    task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>,
    fields: SqlGenerateField[],
    count: number
  ): Promise<void> {
    const read = table.peek();
    if (!read) return;
    const abort = new AbortController();
    review = abort;
    let answer: Awaited<ReturnType<typeof ctx.deps.trpc.sqlGenerate.prepare.mutate>>;
    try {
      answer = await ctx.deps.trpc.sqlGenerate.prepare.mutate(
        { connectionId, locator, fields, count, fingerprint: read.fingerprint },
        { signal: abort.signal }
      );
    } catch (error) {
      // A closed window says nothing: it aborted the review itself.
      if (disposed) return;
      noteRefusal(error);
      ctx.deps.toast.error('Could not prepare the generation', {
        detail: errorMessage(error, 'Unknown error')
      });
      return;
    } finally {
      if (review === abort) review = null;
    }
    // The window closed while the review ran: its answer starts nothing.
    if (disposed) return;
    if (answer.reasons.length > 0 || answer.writeProtected) {
      const confirmed = await ctx.deps.confirm.ask({
        title: answer.writeProtected ? 'Write-Protected Connection' : 'Confirm the Write',
        message: `This generation writes rows to "${shownNameOf(locator)}". Continue anyway?`,
        confirmLabel: 'Generate Anyway',
        cancelLabel: 'Cancel',
        variant: 'danger',
        protection: sqlWriteProtection(answer)
      });
      if (!confirmed || disposed) return;
    }
    const operationId = task.start('Starting data generation...');
    try {
      await task.sent(
        ctx.deps.trpc.sqlGenerate.start.mutate({
          connectionId,
          locator,
          operationId,
          fields,
          count,
          fingerprint: read.fingerprint,
          writeReviewToken: answer.token
        })
      );
    } catch (error) {
      // A refusal after a cover is real, as in MongoDB's window: say it.
      ctx.deps.log.error('Data generation failed', error);
      ctx.deps.toast.error('Generation failed', { detail: errorMessage(error, 'Unknown error') });
      if (disposed) return;
      noteRefusal(error);
      // The window stays open, so the fields can be corrected.
      task.reset();
    }
  }

  return {
    engine: locator.providerId,
    shownName: shownNameOf(locator),
    loading,
    loadError,
    table,
    tableChanged,
    seedFields,
    /** What a cover keeps of this part: the user's sources by column. */
    keptSources: (): [string, SqlGenerateSource][] => [...sourceOverrides.peek()],
    rows,
    setSource,
    problemOf,
    notesOf,
    previewInputOf,
    previewProblemOf,
    previewRows,
    starting,
    start,
    noteRefusal
  };
}

export type SqlGeneratePart = ReturnType<typeof sqlGeneratePart>;
