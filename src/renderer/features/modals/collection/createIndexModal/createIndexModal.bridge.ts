/**
 * Unwraps `createIndexController`'s signals into the plain-value controller the view expects.
 * The form event stops here: `preventDefault()` is React's concern, `submit()` is the controller's.
 *
 * The controller owns the schema subscription and exposes `availableFieldOptions` as a
 * `computed`, so this bridge only unwraps it.
 */
import { useField, useValue } from '@kontsedal/olas-react';
import type { MongoCreateIndexApi } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import type { CreateIndexController } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { useMemo } from 'react';

type Api = MongoCreateIndexApi;

export function useCreateIndexBridge(api: Api): CreateIndexController {
  const availableFieldOptions = useValue(api.availableFieldOptions);

  const fields = useValue(api.fields);
  const unique = useValue(api.unique);
  const sparse = useValue(api.sparse);
  const previewKeys = useValue(api.previewKeys);
  const defaultIndexName = useValue(api.defaultIndexName);
  const previewOptions = useValue(api.previewOptions);
  const partialFilterError = useValue(api.partialFilterError);
  const collationError = useValue(api.collationError);
  const canSubmit = useValue(api.canSubmit);
  const isPending = useValue(api.isPending);

  const indexName = useField(api.indexName);
  const partialFilterExpression = useField(api.partialFilterExpression);
  const collation = useField(api.collation);

  return useMemo(
    () => ({
      connectionName: api.connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,

      fields,
      addField: api.addField,
      removeField: api.removeField,
      updateFieldName: api.updateFieldName,
      toggleFieldOrder: api.toggleFieldOrder,
      moveFieldUp: api.moveFieldUp,
      moveFieldDown: api.moveFieldDown,
      availableFieldOptions,

      indexName: indexName.value,
      setIndexName: (value) => api.indexName.set(value),
      defaultIndexName,
      unique,
      setUnique: (value) => api.unique.set(value),
      sparse,
      setSparse: (value) => api.sparse.set(value),
      partialFilterExpression: partialFilterExpression.value,
      setPartialFilterExpression: (value) => api.partialFilterExpression.set(value),
      partialFilterError,
      collation: collation.value,
      setCollation: (value) => api.collation.set(value),
      collationError,

      previewKeys,
      previewOptions,

      isPending,
      canSubmit,
      onSubmit: (e) => {
        e.preventDefault();
        api.submit();
      },

      modalId: api.modalId,
      closeModal: api.closeModal
    }),
    [
      api,
      availableFieldOptions,
      fields,
      indexName.value,
      defaultIndexName,
      unique,
      sparse,
      partialFilterExpression.value,
      partialFilterError,
      collation.value,
      collationError,
      previewKeys,
      previewOptions,
      canSubmit,
      isPending
    ]
  );
}
