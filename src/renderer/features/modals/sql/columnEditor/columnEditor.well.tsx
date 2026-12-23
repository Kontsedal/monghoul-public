/**
 * The well under an open row: one `label | control` line for each setting the engine has beside the
 * name and the type.
 */
import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import type { ColumnRowScope } from '@renderer/features/modals/sql/columnEditor/columnEditor.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import type {
  ColumnDesign,
  ColumnIdentity
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import type React from 'react';
import { MdAdd, MdDelete } from 'react-icons/md';

export interface TableOption {
  value: string;
  label: string;
}

const IDENTITY_OPTIONS: { value: ColumnIdentity; label: string; description: string }[] = [
  { value: 'none', label: 'None', description: 'The column takes the values you insert' },
  { value: 'always', label: 'Always', description: 'The server numbers each row' },
  { value: 'by-default', label: 'By default', description: 'Numbered unless you insert a value' }
];

const DEFAULT_KIND_OPTIONS = [
  { value: 'DEFAULT', label: 'DEFAULT' },
  { value: 'MATERIALIZED', label: 'MATERIALIZED' },
  { value: 'ALIAS', label: 'ALIAS' }
];

/** One `label | control` line of a row's well. */
function WellLine({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2 @max-[30rem]:grid-cols-1 @max-[30rem]:gap-1">
      <span className="text-xs font-medium text-foreground-tertiary">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const emptyRef = { schema: '', table: '', column: '' };

export function ColumnWell({
  scope,
  tableOptions
}: {
  scope: ColumnRowScope;
  /** The tables a reference suggests. */
  tableOptions: TableOption[];
}) {
  const { engine, column, label, single, disabled, problemOf, update } = scope;
  return (
    <div className="col-start-2 col-end-[-1] flex flex-col gap-1.5 pb-1">
      <WellLine label={engine.defaultKind ? 'Expression' : 'Default'}>
        <div className="flex flex-wrap gap-1.5">
          {engine.defaultKind && (
            <Select
              options={DEFAULT_KIND_OPTIONS}
              value={column.defaultKind ?? 'DEFAULT'}
              onChange={(value) =>
                update({
                  defaultKind: value as ColumnDesign['defaultKind']
                })
              }
              selectSize="sm"
              aria-label={`Default kind of ${label}`}
              className="w-36 shrink-0"
              disabled={disabled}
            />
          )}
          <Input
            value={column.defaultExpression}
            onChange={(event) => update({ defaultExpression: event.target.value })}
            placeholder={engine.defaultPlaceholder}
            inputSize="sm"
            wrapperClassName="min-w-[8rem] flex-1"
            className="font-mono"
            aria-label={`Default of ${label}`}
            invalid={problemOf('defaultExpression') !== undefined}
            disabled={disabled}
          />
        </div>
      </WellLine>
      {engine.identity && (
        <WellLine label="Identity">
          <Select
            options={IDENTITY_OPTIONS}
            value={column.identity ?? 'none'}
            onChange={(value) => update({ identity: value as ColumnIdentity })}
            selectSize="sm"
            aria-label={`Identity of ${label}`}
            className="w-40 max-w-full"
            disabled={disabled}
          />
        </WellLine>
      )}
      {engine.autoincrement && column.primaryKey && (
        <WellLine label="Rowid">
          <Checkbox
            checked={column.autoincrement === true}
            onChange={(checked) => update({ autoincrement: checked })}
            size="sm"
            label="Autoincrement"
            description="Never reuses the key of a deleted row."
            disabled={disabled}
          />
        </WellLine>
      )}
      {engine.codec && (
        <WellLine label="Codec">
          <Input
            value={column.codec ?? ''}
            onChange={(event) => update({ codec: event.target.value })}
            placeholder="ZSTD(3)"
            inputSize="sm"
            className="font-mono"
            aria-label={`Codec of ${label}`}
            invalid={problemOf('codec') !== undefined}
            disabled={disabled}
          />
        </WellLine>
      )}
      {engine.comment && (
        <WellLine label="Comment">
          <Input
            value={column.comment ?? ''}
            onChange={(event) => update({ comment: event.target.value })}
            inputSize="sm"
            aria-label={`Comment of ${label}`}
            disabled={disabled}
          />
        </WellLine>
      )}
      {(single ? engine.uniqueOnAdd : engine.unique) && (
        <WellLine label="Unique">
          <Checkbox
            checked={column.unique}
            onChange={(checked) => update({ unique: checked })}
            size="sm"
            label="Each value appears once"
            disabled={disabled || column.primaryKey}
          />
        </WellLine>
      )}
      {engine.references && <ReferenceLine scope={scope} tableOptions={tableOptions} />}
    </div>
  );
}

/** The foreign key: a button while there is none, else its table and its column. */
function ReferenceLine({
  scope,
  tableOptions
}: {
  scope: ColumnRowScope;
  tableOptions: TableOption[];
}) {
  const { column, label, disabled, problemOf, update } = scope;
  return (
    <WellLine label="References">
      {column.references === null ? (
        <button
          type="button"
          onClick={() =>
            update({
              references: { schema: '', table: '', column: '' }
            })
          }
          className="flex h-7 items-center gap-1 rounded-md border border-dashed border-[var(--color-border-control)] px-2 text-xs font-medium text-foreground-tertiary transition-colors hover:border-primary hover:text-primary"
          disabled={disabled}
        >
          <MdAdd size={14} aria-hidden="true" />
          Add a reference
        </button>
      ) : (
        <div className="flex items-center gap-1.5">
          <AutocompleteInput
            value={column.references.table}
            onChange={(value) =>
              update({
                references: { ...(column.references ?? emptyRef), table: value }
              })
            }
            onSelect={(value) =>
              update({
                references: { ...(column.references ?? emptyRef), table: value }
              })
            }
            options={tableOptions}
            showAllOnFocus
            inputSize="sm"
            wrapperClassName="min-w-0 flex-1 font-mono"
            placeholder="table"
            ariaLabel={`Table ${label} references`}
            invalid={problemOf('references.table') !== undefined}
            disabled={disabled}
          />
          <Input
            value={column.references.column}
            onChange={(event) =>
              update({
                references: {
                  ...(column.references ?? emptyRef),
                  column: event.target.value
                }
              })
            }
            placeholder="column"
            inputSize="sm"
            wrapperClassName="min-w-0 flex-1"
            className="font-mono"
            aria-label={`Column ${label} references`}
            invalid={problemOf('references.column') !== undefined}
            disabled={disabled}
          />
          <Button
            type="button"
            variant="dangerGhost"
            size="xs"
            onClick={() => update({ references: null })}
            title="Remove the reference"
            aria-label={`Remove the reference of ${label}`}
            disabled={disabled}
          >
            <MdDelete size={14} aria-hidden="true" />
          </Button>
        </div>
      )}
    </WellLine>
  );
}
