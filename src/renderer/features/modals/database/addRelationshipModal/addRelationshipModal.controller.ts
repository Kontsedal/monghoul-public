/**
 * Database Map's Add relationship: a field in one collection that holds another collection's
 * `_id` or key, told to the map by a person rather than found by a scan.
 *
 * The sidecar checks the values once when it saves (`DatabaseMapModel.addRelationship`), so the
 * inspector has evidence to show, and saves it confirmed: a person's word outranks the sample.
 * A later scan measures it again and never takes the verdict away.
 *
 * It opens from two places: the map, and a result's context menu. From a result the
 * source is filled in, the database may never have been scanned, and the field may be one a
 * reshaping aggregation made up. So the collections come from the connection tree as well as the
 * map, the filled-in field stays in its list, and the notice after the save says what the check
 * found, including when no document has the field at all.
 *
 * A map read from a catalog opens the same dialog with
 * `catalog`: its tables and columns are the map's own, the words are table and column, and the
 * target column starts at `id` when the table has one.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { singularOf } from '@renderer/results/resultViewer.references';
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { hintSummary } from '@shared/databaseMap/databaseMapText';
import { parseNodeKey } from '@shared/providers/postgresql/postgresqlMapKey';

/**
 * The collection a field's name points at, when exactly one fits: `customerId`, `customerIds` and
 * `customer_id` name `customers`, and `parentRef` names `parents`. Nothing when the name has no
 * reference suffix or two collections fit, so the dialog never fills in a wrong guess. The
 * suffixes are the ones `mayHoldReference` reads, which are the scan's.
 */
export function guessTarget(
  path: string,
  names: readonly string[],
  /** The name a guess compares: a PostgreSQL node key's table name. */
  nameOf: (name: string) => string = (name) => name
): string | undefined {
  const leaf = path.split('.').at(-1) ?? '';
  const stem = leaf
    .replace(/_(?:ids?|refs?)$/i, '')
    .replace(/([a-z0-9])(?:Ids?|IDs?|Refs?)$/, '$1')
    .toLowerCase();
  if (!stem || stem === leaf.toLowerCase()) return undefined;
  const fits = names.filter((name) => {
    const own = nameOf(name).toLowerCase();
    return own === stem || singularOf(own) === stem;
  });
  return fits.length === 1 ? fits[0] : undefined;
}

/** The toast after a save: what the one check found, and a warning when it found nothing. */
export function addedNotice(relationship: DatabaseMapRelationship): {
  kind: 'success' | 'warning';
  message: string;
  detail?: string;
} {
  const { source, target, evidence } = relationship;
  if (!evidence) {
    return {
      kind: 'warning',
      message: 'Relationship added',
      detail: 'Its values could not be checked, so the map shows no evidence for it yet.'
    };
  }
  const values = evidence.values;
  if (!values) {
    return (evidence.presence?.documents ?? 0) === 0
      ? {
          kind: 'warning',
          message: 'Relationship added, but no document has this field',
          detail: `No sampled document in ${source.collection} has ${source.path}. Check the field name.`
        }
      : {
          kind: 'warning',
          message: 'Relationship added',
          detail: `The values of ${source.path} are not a type a reference holds, so they were not checked.`
        };
  }
  if (values.matched === 0) {
    return {
      kind: 'warning',
      message: 'Relationship added, but no value matched',
      detail: `None of ${values.tested} sampled values of ${source.path} were found in ${target.collection}.`
    };
  }
  return { kind: 'success', message: 'Relationship added', detail: hintSummary(relationship) };
}

export interface AddRelationshipModalProps {
  connectionId: string;
  dbName: string;
  collections: { name: string; fields: string[] }[];
  source?: { collection: string; path: string };
  /** A map read from a catalog: tables and columns, and no `_id`. */
  catalog?: boolean;
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
}

export const addRelationshipModalController = defineController(
  (ctx, props: AddRelationshipModalProps) => {
    const sourceCollection = signal(props.source?.collection ?? '');
    const sourcePath = signal(props.source?.path ?? '');
    /** The target a person picked. `null` until they pick one, and the guess stands in. */
    const chosenTarget = signal<string | null>(null);
    const targetPath = signal('_id');
    const submitting = signal(false);
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
    const connection = computed(() =>
      connectionsSub.data.value?.find((c) => c.id === props.connectionId)
    );
    const connectionName = computed(() => connection.value?.name ?? props.connectionId);

    /** The database's cached collection list. */
    const collectionsSub = createQuery(ctx, catalogListQuery, {
      key: (): [string, string | null] => [props.connectionId, props.dbName]
    });

    const catalog = props.catalog === true;
    /** The map's collections, and the ones the cached list holds that the map has not seen. */
    const collectionNames = computed(() => {
      // A catalog map lists every table it can read: the tree's names are not its node keys.
      const tree = catalog ? [] : (collectionsSub.data.value?.items.map((item) => item.name) ?? []);
      return [...new Set([...props.collections.map((c) => c.name), ...tree])]
        .filter((name) => !name.startsWith('system.'))
        .sort((a, b) => a.localeCompare(b));
    });
    const targetCollection = computed(
      () =>
        chosenTarget.value ??
        guessTarget(
          sourcePath.value,
          collectionNames.value,
          catalog ? (name) => parseNodeKey(name)?.name ?? name : undefined
        ) ??
        ''
    );

    const fieldsOf = (name: string) => props.collections.find((c) => c.name === name)?.fields ?? [];
    // The filled-in field stays in its own list, or the select shows it as empty. A result's field
    // is often not in the stored schema: a nested path past the schema's depth, or no schema yet.
    const sourceFields = computed(() => {
      const fields = fieldsOf(sourceCollection.value).filter((f) => f !== '_id');
      const given = props.source;
      return given && given.collection === sourceCollection.value && !fields.includes(given.path)
        ? [given.path, ...fields]
        : fields;
    });
    const targetFields = computed(() => {
      const fields = fieldsOf(targetCollection.value);
      if (catalog) return fields;
      return fields.includes('_id') ? fields : ['_id', ...fields];
    });
    // A table has no `_id`: its target column starts at `id`, else its first column. The guess
    // can change with the source column, so an effect keeps the column one of the table's.
    const defaultColumn = (fields: readonly string[]) =>
      fields.includes('id') ? 'id' : (fields[0] ?? '');
    if (catalog) {
      targetPath.set('');
      ctx.effect(() => {
        const fields = targetFields.value;
        if (!fields.includes(targetPath.peek())) targetPath.set(defaultColumn(fields));
      });
    }
    const canAdd = computed(
      () =>
        !!sourceCollection.value &&
        !!sourcePath.value &&
        !!targetCollection.value &&
        !!targetPath.value &&
        !submitting.value
    );

    async function submit(): Promise<void> {
      if (!canAdd.peek()) return;
      submitting.set(true);
      try {
        const added = await ctx.deps.trpc.databaseMap.addRelationship.mutate({
          connectionId: props.connectionId,
          dbName: props.dbName,
          source: { collection: sourceCollection.peek(), path: sourcePath.peek() },
          target: { collection: targetCollection.peek(), path: targetPath.peek() }
        });
        ctx.deps.modals.close(props.modalId);
        const notice = addedNotice(added);
        ctx.deps.toast[notice.kind](
          notice.message,
          notice.detail ? { detail: notice.detail } : undefined
        );
      } catch (error) {
        ctx.deps.toast.error('The relationship was not added', {
          detail: errorMessage(error, 'Unknown error')
        });
      } finally {
        submitting.set(false);
      }
    }

    return {
      dbName: props.dbName,
      /** The words of the dialog: a catalog's table and column, or a collection and a field. */
      words: catalog
        ? {
            collection: 'Table',
            field: 'Column',
            source: 'The column that holds the reference',
            fieldHint: 'Columns come from the catalog.',
            targetHint: "Usually the target table's primary key.",
            pick: 'Choose a table'
          }
        : {
            collection: 'Collection',
            field: 'Field',
            source: 'The field that holds the reference',
            fieldHint:
              'Fields come from the stored schema. A nested field reads like a query path: items.productId.',
            targetHint: 'Usually _id. Another field needs an index to be checked.',
            pick: 'Choose a collection'
          },
      connectionName,
      collectionNames,
      sourceCollection,
      sourcePath,
      targetCollection,
      targetPath,
      sourceFields,
      targetFields,
      canAdd,
      submitting,
      setSourceCollection(name: string) {
        sourceCollection.set(name);
        sourcePath.set('');
      },
      setTargetCollection(name: string) {
        targetPath.set(catalog ? defaultColumn(fieldsOf(name)) : '_id');
        chosenTarget.set(name);
      },
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
