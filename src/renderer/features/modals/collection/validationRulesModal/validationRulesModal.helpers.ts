/**
 * Constants and pure helpers, apart from the controller so the view can import
 * the option lists without pulling in a controller module (as `MCPModal` and
 * `CreateIndexModal` do).
 */
import type { CollectionValidation, ValidationForm } from './validationRulesModal.types';

/**
 * The one-click starting point, and it has to be a validator MongoDB will ACCEPT: a
 * `$jsonSchema` with `"required": []` is refused outright ("keyword 'required' cannot be an
 * empty array"), so a template carrying one would turn insert-then-save into a guaranteed error
 * toast. The key is left out instead — a schema with no required fields is spelled by its
 * absence — and a user who wants one types it.
 */
export const DEFAULT_VALIDATOR = `{
  "$jsonSchema": {
    "bsonType": "object",
    "properties": {

    }
  }
}`;

export const LEVEL_OPTIONS = [
  { value: 'strict', label: 'Strict', description: 'Apply to all inserts and updates' },
  { value: 'moderate', label: 'Moderate', description: 'Apply only to valid existing documents' },
  { value: 'off', label: 'Off', description: 'Disable validation' }
];

export const ACTION_OPTIONS = [
  { value: 'error', label: 'Error', description: 'Reject documents that fail validation' },
  { value: 'warn', label: 'Warn', description: 'Log warning but allow the write' }
];

/** What the form shows before the user touches anything. */
export const EMPTY_FORM: ValidationForm = {
  validationLevel: 'off',
  validationAction: 'error',
  validatorJSON: ''
};

/** An empty validator is `{}` on the wire, and an empty textarea in the form. */
export function hasRules(validator: Record<string, unknown> | null | undefined): boolean {
  return !!validator && Object.keys(validator).length > 0;
}

/** The server's state as form values — the starting point for every edit. */
export function formFromServer(state: CollectionValidation | null): ValidationForm {
  if (state === null) return EMPTY_FORM;
  return {
    validationLevel: state.validationLevel,
    validationAction: state.validationAction,
    validatorJSON: hasRules(state.validator) ? JSON.stringify(state.validator, null, 2) : ''
  };
}

/** `null` when the text parses, or is blank; otherwise the parser's message. */
export function jsonErrorOf(text: string): string | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
