/**
 * The key inspector's edit bar: the key's add and whole-value actions as buttons in the value
 * toolbar, then the one-row actions, which act on the one selected row ("Select one row first" with
 * none), so a user who never opens a menu still finds them. The row menu holds the same actions;
 * all open `c.rowEdit`'s one form, except a row's Edit Value on a visible cell, which opens the
 * grid's cell editor. Enter stages a one-line field, Escape cancels; Stage is Save with stage edits
 * off. A disabled action says why in its `title`. A key the build or profile may not write shows no
 * bar. A text-box form takes the value area; a one-line form is a row under the toolbar. `children`
 * place the parts, else they follow each other.
 */
import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { editActionsOf } from '@renderer/features/redis/inspector/redisInspector.editActions';
import type { RedisEditFormOpen } from '@renderer/features/redis/inspector/redisInspector.editForm';
import { editTypeOf } from '@renderer/features/redis/inspector/redisInspector.editRules';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Textarea } from '@renderer/primitives/form/textarea';
import { Fragment, type ReactNode, useId } from 'react';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';

/** The bar's parts: the toolbar's buttons, the form under it, and a form over the value. */
export interface RedisEditSlots {
  buttons: ReactNode;
  /** A one-line form, or why a delete did not stage. */
  form: ReactNode;
  /** A form with a text box, in place of the value; null when none is open. */
  area: ReactNode;
  /**
   * How the key's rows edit, which the table's footer says: a value in its cell (`cell`), a
   * sorted set's score in its cell (`score`), or in the row's menu only (`row`); null when they
   * have no edits.
   */
  hint: 'cell' | 'score' | 'row' | 'delete' | null;
}

const both = (edit: RedisEditSlots | null) =>
  edit ? (
    <>
      {edit.buttons}
      {edit.form}
      {edit.area}
    </>
  ) : null;

/** A bridge with no direct writes stages. */
const STAGES = signal(false);

/** A disabled secondary button's look, on an off button that keeps its focus: no hover, no press. */
const OFF_LOOK =
  'opacity-50 active:opacity-50 cursor-not-allowed enabled:hover:bg-background-secondary active:bg-background-secondary';

const errorLine = (text: string) => (
  <div className="text-xs" style={{ color: 'var(--color-error)' }} role="alert">
    {text}
  </div>
);

/** The open form: its fields, its error and Stage and Cancel, in its layout. */
function EditForm({ c, form }: { c: RedisBrowserBridge; form: RedisEditFormOpen }) {
  const area = form.layout === 'area';
  // With Stage edits off the form writes its change at once: its button says Save.
  const saves = useValue(c.direct?.saves ?? STAGES);
  // Escape on a field closes the form; the form itself takes no key handler (a11y).
  const onEscape = (event: { key: string }) => {
    if (event.key === 'Escape') c.rowEdit.cancel();
  };
  // A pair Add Field just added takes the focus: its field mounts last.
  const added = form.action.pairs ? form.action.fields.at(-2)?.name : undefined;
  // A form with pairs: the ID takes a line, and each Field and Value pair takes a line. Once a
  // second pair exists the first reads Field 1 and Value 1 (the value keys do not change).
  const pairs = form.action.pairs === true && !area;
  const numbered = form.action.pairs === true && form.action.fields.length > 3;
  const elements = form.action.fields.map((field, at) => {
    const value = form.values[field.name] ?? '';
    const label =
      numbered && (field.name === 'field' || field.name === 'value')
        ? `${field.label} 1`
        : field.label;
    const set = (text: string) => c.rowEdit.setValue(field.name, text);
    const focus = at === 0 || (field.name === added && added.startsWith('field.'));
    return field.multiline ? (
      <Textarea
        key={field.name}
        name={field.name}
        label={label}
        textareaSize="xs"
        rows={area ? 8 : 1}
        onKeyDown={onEscape}
        value={value}
        autoFocus={focus}
        onChange={(event) => set(event.target.value)}
        {...(area
          ? { wrapperClassName: 'flex flex-col flex-1 min-h-24', className: 'flex-1 font-mono' }
          : { wrapperClassName: 'w-auto flex-1 min-w-32' })}
      />
    ) : (
      <Input
        key={field.name}
        name={field.name}
        label={label}
        inputSize="xs"
        onKeyDown={onEscape}
        value={value}
        autoFocus={focus}
        onChange={(event) => set(event.target.value)}
        {...(area
          ? {}
          : { wrapperClassName: pairs && at === 0 ? 'w-full' : 'w-auto flex-1 min-w-32' })}
      />
    );
  });
  // The first element is the ID. Each pair after it is a field and a value in one line, which
  // wraps only when the panel is too narrow for both.
  const fields = pairs
    ? [
        elements[0],
        ...Array.from({ length: (elements.length - 1) / 2 }, (_, pair) => (
          <div
            key={form.action.fields[1 + pair * 2]?.name}
            // The tops line up: a Field is an input and a Value a one-row textarea, which is a few
            // pixels taller under its text, so a bottom line would set the two boxes apart.
            className="flex w-full flex-wrap items-start gap-1.5"
          >
            {elements.slice(1 + pair * 2, 3 + pair * 2)}
          </div>
        ))
      ]
    : elements;
  const buttons = (
    <div className="flex gap-1.5">
      {/* A stream entry holds several fields: each click adds a field and a value. */}
      {form.action.pairs ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => c.rowEdit.addPair()}
          data-testid="redis-edit-add-pair"
        >
          Add Field
        </Button>
      ) : null}
      <Button type="submit" variant="primary" size="xs" disabled={form.error !== null}>
        {saves ? 'Save' : 'Stage'}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={() => c.rowEdit.cancel()}>
        Cancel
      </Button>
    </div>
  );
  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    c.rowEdit.submit();
  };
  if (area) {
    return (
      <form
        className="flex flex-col min-h-40 flex-1 rounded border overflow-hidden"
        style={{ borderColor: 'var(--color-border)' }}
        aria-label={form.action.label}
        data-testid="redis-edit-form"
        data-layout="area"
        onSubmit={submit}
      >
        <div className="flex flex-col gap-2 flex-1 min-h-0 overflow-auto p-2">{fields}</div>
        {/* Stage or Save and Cancel at the foot, in the pager's colours, as the value's footer. */}
        <div
          className="border-t flex flex-wrap items-center gap-2 px-2 py-1"
          style={{
            borderColor: 'var(--color-section-resultViewer-paginationBorder)',
            backgroundColor: 'var(--color-section-resultViewer-paginationBackground)'
          }}
        >
          {buttons}
          {form.error ? errorLine(form.error) : null}
        </div>
      </form>
    );
  }
  return (
    <form
      className="flex flex-wrap items-end gap-1.5 p-2 rounded border"
      style={{ borderColor: 'var(--color-border)' }}
      aria-label={form.action.label}
      data-testid="redis-edit-form"
      data-layout="row"
      onSubmit={submit}
    >
      {fields}
      {buttons}
      {form.error ? <div className="w-full">{errorLine(form.error)}</div> : null}
    </form>
  );
}

export function RedisEditBar({
  c,
  children = both
}: {
  c: RedisBrowserBridge;
  /** Places the parts; null when the key takes no edit action. */
  children?: (edit: RedisEditSlots | null) => ReactNode;
}) {
  const ids = useId();
  const payload = useValue(c.inspectorTable.payload);
  const opened = useValue(c.rowEdit.opened);
  const refused = useValue(c.rowEdit.refused);
  const locked = useValue(c.rowEdit.locked);
  const selected = useValue(c.inspectorTable.grid.rowSelection.selected);
  // The row buttons act on one selected row; with none or several they say why they are off.
  const row = selected.size === 1 ? ([...selected][0] ?? null) : null;
  const actions = editActionsOf(c.inspector, payload, row, c.editRefusal);
  if (actions.length === 0) return children(null);
  // The adds and a whole-value edit first, then the actions of the selected row.
  const values = [
    ...actions.filter((one) => one.scope === 'value'),
    ...actions.filter((one) => one.scope === 'row')
  ];
  const buttons =
    values.length > 0 ? (
      <div
        className="flex flex-wrap gap-1.5"
        role="toolbar"
        aria-label="Edit the value"
        data-testid="redis-edit-bar"
      >
        {values.map((one) => {
          const why = one.disabled ?? locked;
          // An off button stays in the Tab order with its reason as its description, as an off
          // menu row does: a disabled button takes no focus, so no one heard why.
          const whyId = `${ids}-${one.id}`;
          return (
            <Fragment key={one.id}>
              <Button
                variant={one.scope === 'row' ? 'ghost' : 'secondary'}
                size="xs"
                aria-disabled={why !== null || undefined}
                aria-describedby={why !== null ? whyId : undefined}
                className={why !== null ? OFF_LOOK : undefined}
                title={why ?? one.label}
                onClick={() => {
                  if (why === null) c.rowEdit.open(one.id, one.scope === 'row' ? row : null);
                }}
                data-testid={`redis-edit-${one.id}`}
              >
                {one.label}
              </Button>
              {why !== null ? (
                <span id={whyId} className="sr-only">
                  {why}
                </span>
              ) : null}
            </Fragment>
          );
        })}
      </div>
    ) : null;
  const form = opened ? <EditForm c={c} form={opened} /> : null;
  return children({
    buttons,
    form: opened?.layout === 'row' ? form : refused ? errorLine(refused) : null,
    area: opened?.layout === 'area' ? form : null,
    // A row's Edit Value, Edit Item or Edit Score edits in the cell.
    hint: actions.some((one) => one.scope === 'row' && one.id === 'edit')
      ? editTypeOf(c.inspector?.type ?? c.inspector?.fact?.type) === 'zset'
        ? 'score'
        : 'cell'
      : actions.some((one) => one.scope === 'row')
        ? actions.every((one) => one.scope !== 'row' || one.id === 'delete' || one.id === 'remove')
          ? 'delete'
          : 'row'
        : null
  });
}
