/**
 * The create-index modal.
 *
 * - The form event stays in React: the controller exposes `submit()` and the bridge calls
 *   `preventDefault`.
 * - Row ids come from a counter, not `Date.now()`, which collides within a millisecond and breaks
 *   the React key and `removeField`.
 * - The controller subscribes `connectionTree.getDbSchemas` for the autocomplete list
 *   (`availableFieldOptions`); submit does not need the field to exist.
 *
 * The submit trims field names while `previewKeys` checks the untrimmed text, which agree. The
 * submit's toast for invalid `partialFilterExpression` JSON is a backstop: `partialFilterError`
 * reports it live.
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
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery, indexesQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { adminProtection } from '@renderer/utils/writeProtection';
import {
  collatedIndexName,
  freeIndexName,
  settingsOf
} from '@shared/providers/mongodb/collatedIndexName';
import { fieldPathOptions } from './createIndexModal.helpers';
import { createSqlIndexController } from './createIndexModal.sql';
import type { CreateIndexModalProps, IndexField } from './createIndexModal.types';

export type CreateIndexControllerProps = CreateIndexModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

function initialFields(initialKeys: Record<string, number> | undefined): IndexField[] {
  const entries = Object.entries(initialKeys ?? {});
  if (entries.length === 0) return [{ id: '1', field: '', order: 1 }];
  return entries.map(([field, order], index) => ({
    id: String(index + 1),
    field,
    order: order === -1 ? -1 : 1
  }));
}

/**
 * The window's controller: a SQL table's index (`createIndexModal.sql.ts`) when the
 * props carry `sql`, else MongoDB's.
 */
export const createIndexController = defineController((ctx, props: CreateIndexControllerProps) =>
  props.sql
    ? createSqlIndexController(ctx, { ...props, sql: props.sql })
    : mongoCreateIndexController(ctx, props)
);

/** The SQL branch's api, which `index.tsx` tells apart by its `kind`. */
export type SqlCreateIndexApi = ReturnType<typeof createSqlIndexController>;
export type MongoCreateIndexApi = ReturnType<typeof mongoCreateIndexController>;

/**
 * Why a JSON object field does not parse, or `null` when it does or is blank. The message names
 * the format with an example rather than quoting the parser.
 */
function jsonObjectError(text: string, example: string): string | null {
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `Must be a JSON object, like ${example}`;
    }
    return null;
  } catch {
    return 'Not valid JSON';
  }
}

/** The object a JSON object field holds, or `undefined` when it is blank or does not parse. */
function jsonObjectOf(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function mongoCreateIndexController(ctx: Ctx, props: CreateIndexControllerProps) {
  const {
    connectionId,
    connectionName,
    dbName,
    collectionName,
    initialKeys,
    initialCollation,
    initialName,
    modalId
  } = props;

  // The autocomplete source. No `enabled` gate — the modal always opens with a real connection and
  // database from its props.
  const schemasSub = createQuery(
    ctx,
    dbSchemasQuery,
    () => [connectionId, dbName] as [string, string]
  );

  /**
   * Read only at submit time, to answer whether this collection is write-protected. The root
   * holds the same subscription for the app's lifetime, so this re-acquires the cached entry
   * rather than refetching.
   */
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  // The collection's indexes: a name the window derives must be one none of them holds.
  // The sidecar's index writes refresh it.
  const indexesSub = createQuery(ctx, indexesQuery, {
    key: (): [string, string, string] => [connectionId, dbName, collectionName]
  });
  const availableFieldOptions = computed(() =>
    fieldPathOptions(schemasSub.data.value, collectionName)
  );

  const fields = signal<IndexField[]>(initialFields(initialKeys));
  const indexName = createField<string>(ctx, '');
  const unique = signal(false);
  const sparse = signal(false);
  const partialFilterExpression = createField<string>(ctx, '');
  // An explain's offer for a query with a collation opens with it.
  // One line, spaced as the placeholder: `{ "locale": "en", "strength": 2 }`.
  const initialCollationText = initialCollation
    ? JSON.stringify(initialCollation, null, 1).replace(/\n\s*/g, ' ')
    : '';
  const collation = createField<string>(ctx, initialCollationText);
  const initialKeysText = JSON.stringify(initialKeys ?? {});
  const initialSettings = initialCollation ? settingsOf(initialCollation) : undefined;

  // Monotonic, starting past the prefilled ids — see note 2 at the top.
  let nextRowId = fields.value.length;
  const takeRowId = () => String(++nextRowId);

  const previewKeys = computed<Record<string, number> | null>(() => {
    const filled = fields.value.filter((field) => field.field.trim());
    if (filled.length === 0) return null;
    const keys: Record<string, number> = {};
    for (const field of filled) keys[field.field.trim()] = field.order;
    return keys;
  });

  /**
   * The name MongoDB will generate when the name field is left empty.
   *
   * Each key as `<path>_<order>`, joined by `_`, which is the server's own rule. The placeholder
   * shows it, so the form names the index it will create. Empty when no key is filled, because
   * there is nothing to generate yet.
   */
  const defaultIndexName = computed(() => {
    const keys = previewKeys.value ?? {};
    // An explain's offer gives its own name: the one its copied command carries, made unique
    // against the collection's indexes. It holds while the keys and the collation are the
    // offer's; an edit of either derives the name again.
    // The collation compares by its settings, so a space typed in the field changes nothing.
    const parsed = jsonObjectOf(collation.value);
    if (
      initialName &&
      parsed &&
      settingsOf(parsed) === initialSettings &&
      JSON.stringify(keys) === initialKeysText
    ) {
      return initialName;
    }
    // With a collation the name holds it: the server refuses a second `status_1` beside a
    // simple one with the same keys. A name an index of the collection
    // holds gets a number after it.
    if (Object.keys(keys).length > 0 && typeof parsed?.['locale'] === 'string') {
      const indexes = (indexesSub.data.value ?? []) as ReadonlyArray<{ name?: string }>;
      const taken = new Set(indexes.flatMap((index) => (index.name ? [index.name] : [])));
      return freeIndexName(collatedIndexName(keys, parsed), taken);
    }
    return Object.entries(keys)
      .map(([path, order]) => `${path}_${order}`)
      .join('_');
  });

  /**
   * Does the partial filter text parse? `null` while empty. The error shows while typing, because
   * the preview drops an unparseable filter and would look valid. The message names the expected
   * format rather than `JSON.parse`'s character offset.
   */
  const partialFilterError = computed<string | null>(() =>
    jsonObjectError(partialFilterExpression.value, '{ "status": "active" }')
  );
  const collationError = computed<string | null>(() => {
    const error = jsonObjectError(collation.value, '{ "locale": "en", "strength": 2 }');
    if (error) return error;
    const parsed = jsonObjectOf(collation.value);
    // The server refuses a collation with no locale.
    return parsed && typeof parsed['locale'] !== 'string'
      ? 'Must name a locale, like { "locale": "en" }'
      : null;
  });

  const previewOptions = computed<Record<string, unknown> | null>(() => {
    const options: Record<string, unknown> = {};
    // With a collation, the default name that holds it is sent, so the preview shows it too.
    const parsed = jsonObjectOf(collation.value);
    const collated = typeof parsed?.['locale'] === 'string';
    const name = indexName.value || (collated ? defaultIndexName.value : '');
    if (name) options['name'] = name;
    if (unique.value) options['unique'] = true;
    if (sparse.value) options['sparse'] = true;
    if (partialFilterExpression.value.trim()) {
      try {
        options['partialFilterExpression'] = JSON.parse(partialFilterExpression.value);
      } catch {
        // Invalid JSON — left out of the preview, but rejected on submit.
      }
    }
    const parsedCollation = jsonObjectOf(collation.value);
    if (parsedCollation) options['collation'] = parsedCollation;
    return Object.keys(options).length > 0 ? options : null;
  });

  const createIndex = trpcMutation(ctx, ctx.deps.trpc.connectionTree.createIndex, {
    name: 'connectionTree.createIndex',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to create index'
  });

  function addField(): void {
    fields.set([...fields.value, { id: takeRowId(), field: '', order: 1 }]);
  }

  function removeField(fieldId: string): void {
    if (fields.value.length === 1) {
      ctx.deps.toast.error('At least one field is required');
      return;
    }
    fields.set(fields.value.filter((field) => field.id !== fieldId));
  }

  function updateFieldName(fieldId: string, value: string): void {
    fields.set(
      fields.value.map((field) => (field.id === fieldId ? { ...field, field: value } : field))
    );
  }

  function toggleFieldOrder(fieldId: string): void {
    fields.set(
      fields.value.map((field) =>
        field.id === fieldId ? { ...field, order: field.order === 1 ? -1 : 1 } : field
      )
    );
  }

  function swap(index: number, other: number): void {
    const next = [...fields.value];
    const a = next[index];
    const b = next[other];
    if (a === undefined || b === undefined) return;
    next[index] = b;
    next[other] = a;
    fields.set(next);
  }

  function moveFieldUp(index: number): void {
    if (index === 0) return;
    swap(index, index - 1);
  }

  function moveFieldDown(index: number): void {
    if (index >= fields.value.length - 1) return;
    swap(index, index + 1);
  }

  async function submit(): Promise<void> {
    const filled = fields.value.filter((field) => field.field.trim());
    if (filled.length === 0) {
      ctx.deps.toast.error('Please enter at least one field name');
      return;
    }

    const names = filled.map((field) => field.field.trim());
    if (names.length !== new Set(names).size) {
      ctx.deps.toast.error('Duplicate field names are not allowed');
      return;
    }

    let partialFilter: Record<string, unknown> | undefined;
    if (partialFilterExpression.value.trim()) {
      try {
        partialFilter = JSON.parse(partialFilterExpression.value);
      } catch {
        ctx.deps.toast.error('Invalid partial filter expression JSON');
        return;
      }
    }

    const keys: Record<string, 1 | -1> = {};
    for (const field of filled) keys[field.field.trim()] = field.order;
    // `collationError` holds the button while the collation names no locale.
    const parsedCollation = jsonObjectOf(collation.value);
    const collationOption =
      parsedCollation && typeof parsedCollation['locale'] === 'string'
        ? { ...parsedCollation, locale: parsedCollation['locale'] }
        : undefined;

    // With a collation, an empty name field sends the default name that holds it.
    const name =
      indexName.value.trim() ||
      (collationError.peek() === null && jsonObjectOf(collation.value)
        ? defaultIndexName.peek()
        : '');

    // An index change is a write, and the sidecar refuses it on protected scope — so ask here
    // rather than letting the refusal arrive as an error toast on a form the user just filled in.
    const protection = adminProtection(
      connectionsSub.data.peek()?.find((c) => c.id === connectionId),
      dbName,
      collectionName
    );
    if (protection.bypass) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Create Index',
        message: `Create the index on "${collectionName}" anyway?`,
        confirmLabel: 'Create Anyway',
        ...protection.confirmProps
      });
      if (!confirmed) return;
    }

    try {
      const result = await createIndex.run({
        connectionId,
        dbName,
        collectionName,
        bypassWriteProtection: protection.bypass,
        keys,
        options: {
          ...(name ? { name } : {}),
          unique: unique.value,
          sparse: sparse.value,
          ...(partialFilter ? { partialFilterExpression: partialFilter } : {}),
          ...(collationOption ? { collation: collationOption } : {})
        }
      });
      ctx.deps.toast.success(`Index "${result.indexName}" created successfully`);
      // The sidebar's index list comes from the database's descriptions;
      // awaited before the close.
      await bindFor(ctx.deps.trpc, catalogDescriptionsQuery).invalidate(connectionId, dbName);
      ctx.deps.modals.close(modalId);
    } catch {
      // Error toast already raised by the mutation's onError.
    }
  }

  return {
    kind: 'mongo' as const,
    connectionId,
    connectionName,
    dbName,
    collectionName,
    modalId,
    closeModal: (id: string) => ctx.deps.modals.close(id),

    fields,
    availableFieldOptions,
    addField,
    removeField,
    updateFieldName,
    toggleFieldOrder,
    moveFieldUp,
    moveFieldDown,

    indexName,
    defaultIndexName,
    unique,
    sparse,
    partialFilterExpression,
    collation,

    previewKeys,
    previewOptions,
    partialFilterError,
    collationError,
    // An unparseable filter or collation holds the button rather than a submit into a toast.
    canSubmit: computed(
      () =>
        previewKeys.value !== null &&
        partialFilterError.value === null &&
        collationError.value === null
    ),
    isPending: createIndex.isPending,
    submit
  };
}
