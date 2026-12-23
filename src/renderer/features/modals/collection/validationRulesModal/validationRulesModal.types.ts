/**
 * The view contract, stated explicitly.
 */
import type { TrpcClient } from '@renderer/platform/deps';

/** Taken from the procedure's output rather than restated. */
export type CollectionValidation = Awaited<
  ReturnType<TrpcClient['connectionTree']['getCollectionValidation']['query']>
>;

export type ValidationLevel = CollectionValidation['validationLevel'];
export type ValidationAction = CollectionValidation['validationAction'];

/** The three editable values, as one record so "edited at all" is one question. */
export interface ValidationForm {
  validationLevel: ValidationLevel;
  validationAction: ValidationAction;
  validatorJSON: string;
}

export interface ValidationRulesModalProps {
  connectionId: string;
  connectionName: string;
  dbName: string;
  collectionName: string;
}

export interface ValidationRulesController {
  connectionName: string;
  dbName: string;
  collectionName: string;

  isLoading: boolean;
  isError: boolean;
  errorMessage: string | null;
  refetch: () => void;
  /** The server's current state, for the "live" badge — not the form. */
  queryData: CollectionValidation | null;

  validationLevel: ValidationLevel;
  validationAction: ValidationAction;
  validatorJSON: string;
  hasChanges: boolean;
  /** Lags the textarea by 300ms so an error does not flash mid-keystroke. */
  jsonError: string | null;

  hasValidator: boolean;
  isActive: boolean;
  isPending: boolean;

  handleLevelChange: (value: string) => void;
  handleActionChange: (value: string) => void;
  handleValidatorChange: (value: string) => void;
  handleInsertTemplate: () => void;
  handleSave: () => void;
  handleRemove: () => void;

  modalId: string;
  closeModal: (id: string) => void;
}
