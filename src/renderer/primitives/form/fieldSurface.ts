/**
 * What a text field looks like, minus its box.
 *
 * `Input`, `Textarea` and `SearchInput` are one control drawn three ways: the surface, the
 * border, the focus ring and the disabled treatment are identical, and only the geometry (a
 * fixed height, vertical padding, a wrapper with room for an icon) differs. One class list, so
 * they cannot drift apart one paste at a time.
 *
 * It lives beside them rather than inside `input/` so that mocking one primitive in a test does
 * not take the styling out of its siblings: `connectionModal.view.client.test.tsx` mocks `Input` whole.
 */
const FIELD_BASE =
  'w-full border rounded-md bg-background-secondary text-foreground transition-[color,background-color,border-color,box-shadow] duration-200 disabled:bg-background-tertiary disabled:text-foreground-tertiary disabled:cursor-not-allowed';

/** For a control that IS the focusable element — `Input`, `Textarea`. */
export const FIELD_SURFACE = `${FIELD_BASE} focus:outline-none focus:ring-1`;

/**
 * For a control that WRAPS the focusable element — `SearchInput`, whose `<input>` is borderless
 * inside a bordered box, so the box has to light up from `focus-within` instead. Written out
 * rather than derived, because Tailwind finds classes by scanning source text: a `focus-within:`
 * prefix assembled at runtime is a class that never gets generated.
 */
export const FIELD_SURFACE_WITHIN = `${FIELD_BASE} focus-within:ring-1`;

/**
 * What a field's VALIDITY paints, shared for the same reason as the surface.
 *
 * THREE states, not two. A field that turns green on a value the app has accepted says something
 * a merely-not-wrong border does not, such as the colour picker's hex box.
 */
export const FIELD_STATUS_VARIANTS = {
  error: 'border-error focus:border-error focus:ring-error',
  success: 'border-success focus:border-success focus:ring-success',
  none: 'border-[var(--color-border-control)] focus:border-primary focus:ring-primary'
} as const;

/** Its `focus-within` twin, for the same reason as `FIELD_SURFACE_WITHIN`. */
export const FIELD_STATUS_VARIANTS_WITHIN = {
  error: 'border-error focus-within:border-error focus-within:ring-error',
  success: 'border-success focus-within:border-success focus-within:ring-success',
  none: 'border-[var(--color-border-control)] focus-within:border-primary focus-within:ring-primary'
} as const;

/** What a caller passes; `none` is the ordinary field. */
export type FieldStatus = keyof typeof FIELD_STATUS_VARIANTS;

/** `error` wins over `valid` — a field cannot be both, and the failure is the one to show. */
export const fieldStatus = (invalid: boolean, valid = false): FieldStatus =>
  invalid ? 'error' : valid ? 'success' : 'none';
