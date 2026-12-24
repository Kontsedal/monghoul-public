/**
 * The refusal of a grid change set that does not fit its snapshot: a
 * token, a column, a value or a limit. Every engine's batch builder throws it before any statement
 * exists, so the route answers one code for all of them.
 */

/** The client's change set does not fit the snapshot; nothing was built. */
export class EditInputError extends Error {
  readonly code = 'EDIT_INPUT_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'EditInputError';
  }
}
