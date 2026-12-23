/**
 * Unwraps `validationRulesController`'s signals into the plain-value controller the view expects.
 *
 * The controller subscribes `connectionTree.getCollectionValidation` with `createQuery` and exposes it
 * as `api.validation`, which this bridge unwraps with `useQuery` into the view's `isLoading` /
 * `isError` / `errorMessage` / `refetch` / `queryData` contract. No cache read remains here.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useQuery, useValue } from '@kontsedal/olas-react';
import type { validationRulesController } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller';
import type { ValidationRulesController } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { useCallback, useMemo } from 'react';

type Api = CtrlApi<typeof validationRulesController>;

export function useValidationRulesBridge(api: Api): ValidationRulesController {
  const validation = useQuery(api.validation);
  const queryData = validation.data ?? null;
  const isError = validation.status === 'error';
  const errorMessage = validation.error instanceof Error ? validation.error.message : null;

  const validationLevel = useValue(api.validationLevel);
  const validationAction = useValue(api.validationAction);
  const validatorJSON = useValue(api.validatorJSON);
  const hasChanges = useValue(api.hasChanges);
  const jsonError = useValue(api.jsonError);
  const hasValidator = useValue(api.hasValidator);
  const isActive = useValue(api.isActive);
  const isPending = useValue(api.isPending);

  const refetch = useCallback(() => void validation.refetch(), [validation.refetch]);
  const handleSave = useCallback(() => void api.handleSave(), [api]);
  const handleRemove = useCallback(() => void api.handleRemove(), [api]);

  return useMemo(
    () => ({
      connectionName: api.connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,

      isLoading: validation.isLoading,
      isError,
      errorMessage,
      refetch,
      queryData,

      validationLevel,
      validationAction,
      validatorJSON,
      hasChanges,
      jsonError,

      hasValidator,
      isActive,
      isPending,

      handleLevelChange: api.handleLevelChange,
      handleActionChange: api.handleActionChange,
      handleValidatorChange: api.handleValidatorChange,
      handleInsertTemplate: api.handleInsertTemplate,
      handleSave,
      handleRemove,

      modalId: api.modalId,
      closeModal: api.closeModal
    }),
    [
      api,
      validation.isLoading,
      isError,
      errorMessage,
      queryData,
      refetch,
      validationLevel,
      validationAction,
      validatorJSON,
      hasChanges,
      jsonError,
      hasValidator,
      isActive,
      isPending,
      handleSave,
      handleRemove
    ]
  );
}
