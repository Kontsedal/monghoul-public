/**
 * The query parameters strip of a SQL draft: one field per `$1` or `{name:Type}` the text uses,
 * shown only while it uses one, each MongoDB's `EditInputs` (value, and NULL where allowed). Values
 * save with the draft; Enter runs, and a run missing a value focuses its field (`focusRequest`).
 * PostgreSQL's types are asked of the server when focus enters; a field takes the server's type,
 * else the text's, with the grid editor's input for it (booleans, a calendar, enum labels, text).
 * An out-of-range number is marked; an unknown type says so with the server's reason on hover.
 */

import { useValue } from '@kontsedal/olas-react';
import {
  invalidValueText,
  type ParameterInput as ParameterInputOf,
  parameterInputOf
} from '@renderer/features/sqlQuery/parameters/parameterInputs';
import type { ParameterField } from '@renderer/features/sqlQuery/parameters/providerQuery.parameters';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { Button } from '@renderer/primitives/form/button';
import {
  EditInputs,
  type EditInputType,
  type EditTypeOption
} from '@renderer/results/components/edit/editInputs';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { MdClose } from 'react-icons/md';

/** The value kind `EditInputs` draws for an input: an enum is a text with its labels. */
const VALUE_TYPES: Record<ParameterInputOf['kind'], EditInputType> = {
  text: 'string',
  integer: 'string',
  decimal: 'string',
  enum: 'string',
  boolean: 'boolean',
  date: 'date'
};

/** The words in place of a type the server could not tell. */
const UNKNOWN_TYPE_LABEL = 'type unknown';

/** What the field's hover says: the label, the type, other types, and the one-line rule. */
function titleOf(field: ParameterField, input: ParameterInputOf): string {
  return [
    field.label,
    input.typeLabel,
    input.unknown ? `The server could not tell the type: ${input.unknown}` : null,
    field.otherTypes.length > 0 ? `also ${field.otherTypes.join(', ')}` : null,
    field.value === undefined ? 'no value entered' : null,
    'A value with a line break cannot be typed here.'
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

function ParameterInput({ api, field }: { api: ProviderQueryApi; field: ParameterField }) {
  const input = parameterInputOf(field);
  const valueType = VALUE_TYPES[input.kind];
  const codec = input.codec ?? null;
  const invalid = invalidValueText(input, field.value);
  const typeOptions: EditTypeOption[] = [
    { value: valueType, label: 'Value' },
    ...(field.nullable ? [{ value: 'null' as const, label: 'NULL' }] : [])
  ];
  const entered = field.value !== undefined;
  return (
    <div
      // A date field takes room for its whole placeholder (`YYYY-MM-DD HH:MM:SS+00`).
      className={cn('flex items-center gap-1.5 max-w-full', codec ? 'min-w-80' : 'min-w-40')}
      data-parameter={field.name}
      data-input={input.kind}
      data-testid={`parameter ${field.name}`}
    >
      <span
        className="text-11 font-semibold shrink-0 truncate max-w-32"
        style={{
          color: entered ? 'var(--color-foreground-secondary)' : 'var(--color-foreground-tertiary)'
        }}
        title={titleOf(field, input)}
      >
        {field.label}
        {input.typeLabel || input.unknown ? (
          <span
            className={cn('font-normal', input.unknown && !input.typeLabel && 'italic')}
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {' '}
            {input.typeLabel ?? UNKNOWN_TYPE_LABEL}
          </span>
        ) : null}
      </span>
      {field.refusal ? (
        <span
          className="text-10 min-w-0 truncate"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          title={field.refusal}
        >
          {field.refusal}
        </span>
      ) : (
        <>
          <EditInputs
            currentType={field.value === null ? 'null' : valueType}
            // A boolean shows no choice until it holds true or false.
            value={
              valueType === 'boolean'
                ? field.value === 'true' || field.value === 'false'
                  ? field.value === 'true'
                  : ''
                : (field.value ?? '')
            }
            isSmall={true}
            {...(invalid ? { error: invalid } : {})}
            {...(input.labels ? { enumValues: input.labels } : {})}
            booleanGroup={true}
            // The strip shows while the user types in the editor: a field never takes the focus
            // on mount, only when a run asks for its value.
            autoFocus={false}
            typeOptions={typeOptions}
            {...(codec ? { dateCodec: codec } : {})}
            onTypeChange={(next) => {
              if (next === 'null') api.parameters.setValue(field.name, null);
              // A boolean back from NULL holds no value: Run asks for it, and sends no ''.
              else if (valueType === 'boolean') api.parameters.unset(field.name);
              else api.parameters.setValue(field.name, '');
            }}
            onValueChange={(value) =>
              api.parameters.setValue(
                field.name,
                typeof value === 'boolean' ? String(value) : String(value ?? '')
              )
            }
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              // Enter that ends an IME composition picks the text and does not run.
              if (e.key === 'Enter') api.run();
              // Escape leaves the strip for the editor.
              else if (e.key === 'Escape') {
                e.preventDefault();
                api.parameters.leave();
              }
            }}
          />
          {entered && (
            <Button
              variant="ghost"
              size="xs"
              aria-label={`Clear the value of ${field.label}`}
              title={`Clear the value of ${field.label}`}
              onClick={() => api.parameters.unset(field.name)}
            >
              <MdClose size={12} />
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function ParameterBar({ api }: { api: ProviderQueryApi }): React.JSX.Element | null {
  const fields = useValue(api.parameters.fields);
  const focus = useValue(api.parameters.focusRequest);
  const ref = useRef<HTMLFieldSetElement>(null);
  // A run that misses a value asks for it here: the field's first control takes the focus.
  useEffect(() => {
    if (!focus) return;
    const field = ref.current?.querySelector(`[data-parameter="${CSS.escape(focus.name)}"]`);
    const target =
      field?.querySelector<HTMLElement>(
        '[data-testid="edit-value"], [data-testid="edit-date-input"]'
      ) ?? field?.querySelector<HTMLElement>('input, button, [tabindex="0"]');
    target?.focus();
  }, [focus]);
  // The focus came in from outside the strip: ask the server for the types. A
  // listener, not an `onFocus` prop: the strip is a group, and a group takes no handler.
  const shown = fields.length > 0;
  const describe = api.parameters.describe;
  useEffect(() => {
    const strip = ref.current;
    if (!shown || !strip) return;
    const onFocusIn = (e: FocusEvent) => {
      if (!strip.contains(e.relatedTarget as Node | null)) void describe();
    };
    strip.addEventListener('focusin', onFocusIn);
    return () => strip.removeEventListener('focusin', onFocusIn);
  }, [shown, describe]);
  if (!shown) return null;
  return (
    <fieldset
      ref={ref}
      aria-label="Query parameters"
      data-testid="parameter-bar"
      className="shrink-0 m-0 min-w-0 p-0 border-0 border-b border-solid max-h-[120px] overflow-auto"
      // The result viewer's editing surface, which EditInputs' field tokens are tuned against.
      style={{
        backgroundColor: 'var(--color-section-resultViewer-editingOverlayBackground)',
        borderColor: 'var(--color-section-resultViewer-editingInputBorder)'
      }}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1">
        {fields.map((field) => (
          <ParameterInput key={field.name} api={api} field={field} />
        ))}
      </div>
    </fieldset>
  );
}
