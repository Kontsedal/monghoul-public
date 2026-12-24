/**
 * What the schemas of the database offer the builder: the collections, the chosen one's fields, enum
 * values and indexes, and the fields each stage receives from the stage before it.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { collectEnumValues } from '@renderer/editor/mongodb/completion/completionHelpers';
import { collectAllFieldPaths } from '@renderer/editor/mongodb/completion/fieldPaths';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { PipelineStage } from './codegen/pipelineCodegen';

/** A dynamic import: `stageFields` pulls acorn (146 KB). Base fields are offered until it lands. */
type StageFieldsModule = typeof import('@renderer/editor/mongodb/parse/stageFields');

/** Stable identity, so structural sharing holds. */
const NO_FIELD_PATHS: string[][] = [];

export interface SchemaFieldsCollaborators {
  collectionName: ReadSignal<string>;
  stages: ReadSignal<PipelineStage[]>;
  dbSchemas: ReadSignal<DbSchema[]>;
}

export function createSchemaFields(ctx: Ctx, collaborators: SchemaFieldsCollaborators) {
  const { collectionName, stages, dbSchemas } = collaborators;

  const collectionOptions = computed(() => {
    const opts = dbSchemas.value.map((s) => ({
      value: s.collectionName,
      label: s.collectionName
    }));
    const cn = collectionName.value;
    if (cn && !opts.some((o) => o.value === cn)) {
      opts.unshift({ value: cn, label: cn });
    }
    return opts;
  });

  const selectedSchema = computed(
    () => dbSchemas.value.find((s) => s.collectionName === collectionName.value)?.schema
  );

  const fieldPaths = computed(() => {
    const schema = selectedSchema.value;
    return schema ? collectAllFieldPaths(schema.fields) : [];
  });

  const enumValues = computed(() => {
    const schema = selectedSchema.value;
    if (!schema) return new Map<string, string[]>();
    return collectEnumValues(schema.fields);
  });

  const stageFields = signal<StageFieldsModule | null>(null);
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
  });
  // Closing the builder before the chunk arrives must not write into a disposed signal.
  void import('@renderer/editor/mongodb/parse/stageFields')
    .then((mod) => {
      // Setting a signal after dispose does not throw, so this prevents a pointless write
      // rather than an error — which is why no test asserts it.
      if (!disposed) stageFields.set(mod);
    })
    .catch(() => {
      // A chunk that will not load leaves every stage on the base field paths, which is the
      // documented fallback rather than a broken builder.
    });

  const fieldPathsPerStage = computed(() => {
    const mod = stageFields.value;
    if (!mod) return NO_FIELD_PATHS;
    return mod.computeFieldPathsPerStage(stages.value, fieldPaths.value, dbSchemas.value);
  });

  const indexedFields = computed(() => {
    const schema = dbSchemas.value.find((s) => s.collectionName === collectionName.value);
    if (!schema?.indexes) return undefined;
    const fields = new Set<string>();
    for (const idx of schema.indexes) {
      for (const key of Object.keys(idx.keys)) fields.add(key);
    }
    return fields.size > 0 ? fields : undefined;
  });

  const collectionIndexes = computed(() => {
    const schema = dbSchemas.value.find((s) => s.collectionName === collectionName.value);
    return schema?.indexes;
  });

  return {
    collectionOptions,
    fieldPaths,
    fieldPathsPerStage,
    enumValues,
    indexedFields,
    collectionIndexes
  };
}
