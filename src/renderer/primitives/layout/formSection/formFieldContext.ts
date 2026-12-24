import { createContext, type RefObject, useContext, useLayoutEffect, useState } from 'react';

/**
 * The id of the error message a `FormField` prints, for the control inside it.
 *
 * `FormField` takes any children, so it cannot put `aria-describedby` on its control itself.
 * It gives the id through this context instead, and `Input` and `Textarea` point their
 * `aria-describedby` at it, so a field that says it is invalid can also say why.
 *
 * `undefined` when the field has no error. A `FormField` always provides a value, so a field
 * inside another field never takes the outer field's message.
 */
const FormFieldErrorIdContext = createContext<string | undefined>(undefined);

export const FormFieldErrorIdProvider = FormFieldErrorIdContext.Provider;

/** The id of the enclosing `FormField`'s error message, or `undefined` when there is none. */
export const useFormFieldErrorId = (): string | undefined => useContext(FormFieldErrorIdContext);

/**
 * The id of the label a `FormField` prints, for the control inside it: the field's `role="group"`
 * is named by the label, but the control needs a name too, or a screen reader says "edit text" with
 * no name. A control with no name of its own points `aria-labelledby` here (`useFormFieldLabelId`;
 * `Input` and `Textarea` via `useFormFieldLabelledBy`). `undefined` without a label; every
 * `FormField` provides a value, so a nested field never takes the outer label.
 */
const FormFieldLabelIdContext = createContext<string | undefined>(undefined);

export const FormFieldLabelIdProvider = FormFieldLabelIdContext.Provider;

/** The id of the enclosing `FormField`'s label, or `undefined` when there is none. */
export const useFormFieldLabelId = (): string | undefined => useContext(FormFieldLabelIdContext);

/**
 * The `aria-labelledby` of a text field inside a `FormField`: the field's label id, or `undefined`
 * when the field has a name of its own.
 *
 * `hasOwnName` is the caller's `aria-label`, `aria-labelledby` or `label` prop. A `<label htmlFor>`
 * that the caller puts elsewhere is also a name of its own, and only the DOM can show it, so a
 * layout effect reads the element's `labels` before the browser paints. The caller's name wins
 * because `aria-labelledby` would replace it.
 */
export function useFormFieldLabelledBy(
  ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  hasOwnName: boolean
): string | undefined {
  const labelId = useFormFieldLabelId();
  const [hasHtmlForLabel, setHasHtmlForLabel] = useState(false);
  useLayoutEffect(() => {
    if (labelId === undefined || hasOwnName) return;
    setHasHtmlForLabel((ref.current?.labels?.length ?? 0) > 0);
  });
  return labelId !== undefined && !hasOwnName && !hasHtmlForLabel ? labelId : undefined;
}
