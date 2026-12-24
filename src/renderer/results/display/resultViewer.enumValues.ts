/** The values the open edit's field may hold, when the collection's schema names them. */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { SchemaField } from '@shared/types';

export function editingEnumValuesOf({
  editingState,
  collectionName,
  dbSchemas
}: {
  editingState: ReadSignal<{ path: string } | null>;
  collectionName: ReadSignal<string | undefined>;
  dbSchemas: ReadSignal<DbSchema[]>;
}): ReadSignal<string[] | undefined> {
  return computed<string[] | undefined>(() => {
    const state = editingState.value;
    const coll = collectionName.value;
    const schemas = dbSchemas.value;
    if (!state || !coll || !schemas.length) return undefined;
    const fieldPath = state.path.replace(/^doc\[\d+\]\./, '');
    const schema = schemas.find((s) => s.collectionName === coll)?.schema;
    if (!schema) return undefined;
    const parts = fieldPath.split('.');
    let fields: SchemaField[] = schema.fields;
    for (let i = 0; i < parts.length; i++) {
      const field = fields.find((f) => f.name === parts[i]);
      if (!field) return undefined;
      if (i === parts.length - 1) return field.enumValues;
      if (!field.nested) return undefined;
      fields = field.nested;
    }
    return undefined;
  });
}
