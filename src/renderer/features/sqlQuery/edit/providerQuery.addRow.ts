/**
 * The Add row form of the SQL grid, a part of the cell editor's
 * module (`providerQuery.edit.ts`). It lists every field of the insert descriptor, also the
 * columns the SELECT left out. A required field starts empty and gets the focus; a field with a
 * default starts at `DEFAULT`, any other at `NULL`. Stage row adds the row and its values in one
 * intent: when a value is refused, the form stays open and the draft does not change. With Stage
 * edits off the same intent writes the row at once (`providerQuery.direct.ts`).
 */
import { computed, signal } from '@kontsedal/olas-core';
import type { PgInsertField } from '@shared/providers/postgresql/postgresqlEdit';
import type { EditableResult } from './providerMutationDraft';
import { type ProviderDirect, WRITING_TEXT } from './providerQuery.direct';
import { inputTypeOf } from './providerQuery.editOrder';
import { booleanWriteOf, editValueOf, type SqlEditKind } from './providerQuery.editValue';
import type { ProviderMutation } from './providerQuery.mutation';

/** One field of the Add row form. */
export interface AddRowField {
  field: PgInsertField;
  kind: SqlEditKind;
  text: string;
  /** The field offers true and false, which stage 1 and 0 when `bits` is set. */
  isBoolean: boolean;
  bits?: true;
}

export interface AddRowForm {
  fields: AddRowField[];
  error?: string;
}

export interface AddRowInputs {
  mutation: ProviderMutation;
  direct?: ProviderDirect;
  /** The facts of an editable result, or why the result stages nothing. */
  editableFacts(): { ok: true; facts: EditableResult } | { ok: false; reason: string };
}

export function createAddRow(inputs: AddRowInputs) {
  const { mutation, direct } = inputs;
  const form = signal<AddRowForm | null>(null);

  function fieldStart(field: PgInsertField): AddRowField {
    const write = booleanWriteOf(inputTypeOf(field), mutation.gridEdits.peek().booleans);
    const choice = {
      isBoolean: write !== null,
      ...(write === 'bits' ? { bits: true as const } : {})
    };
    // A boolean shows `false` first, so it stages `false`, or 0.
    if (field.required && !field.hasDefault) {
      return { field, kind: 'value', text: write ? 'false' : '', ...choice };
    }
    return { field, kind: field.hasDefault ? 'default' : 'null', text: '', ...choice };
  }

  const api = {
    addRowForm: computed(() => form.value),
    /** Opens the Add row form; answers why it did not, or null. */
    openAddRow(): string | null {
      if (direct?.blocked.peek()) return WRITING_TEXT;
      const allowed = inputs.editableFacts();
      if (!allowed.ok) return allowed.reason;
      const { insert } = allowed.facts;
      if (insert.refusal === 'no-insert-privilege') return 'The login may not add rows here.';
      if (insert.refusal === 'required-column') {
        return 'A required column cannot be written by this login.';
      }
      // The required fields first, each group in the table's order.
      const ordered = [
        ...insert.fields.filter((f) => f.required),
        ...insert.fields.filter((f) => !f.required)
      ];
      form.set({ fields: ordered.map(fieldStart) });
      return null;
    },
    setField(fieldId: string, patch: { kind?: SqlEditKind; text?: string }): void {
      const open = form.peek();
      if (!open) return;
      form.set({
        fields: open.fields.map((f) => {
          if (f.field.fieldId !== fieldId) return f;
          const next = { ...f, ...patch };
          // A boolean's value shows `false` for any other text.
          if (next.kind === 'value' && f.isBoolean && next.text !== 'true') {
            next.text = 'false';
          }
          return next;
        })
      });
    },
    /** Stages the form's row; the form stays open with the reason when the draft refuses it. */
    stageRow(): boolean {
      const open = form.peek();
      if (!open) return false;
      // One intent: with Stage edits off the whole row is written at once.
      const reason = (direct ? direct.run : (intent: () => string | null) => intent())(() => {
        const added = mutation.addRow();
        if ('reason' in added) return added.reason;
        for (const f of open.fields) {
          const refused = mutation.setNewValue(
            added.draftId,
            f.field.fieldId,
            editValueOf(f.kind, f.text, f.bits)
          );
          if (refused !== null) {
            // The row goes again, so the draft is as it was before the form.
            mutation.removeNewRow(added.draftId);
            return `${f.field.name}: ${refused}`;
          }
        }
        return null;
      });
      if (reason !== null) {
        form.set({ ...open, error: reason });
        return false;
      }
      form.set(null);
      return true;
    },
    cancelAddRow(): void {
      form.set(null);
    }
  };
  return { form, api };
}
