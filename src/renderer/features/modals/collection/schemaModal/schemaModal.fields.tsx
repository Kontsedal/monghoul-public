/**
 * The Fields tab: every field with its types and their shares, where it is present, its values,
 * and two actions (copy the path, insert it into the query).
 *
 * A row is a `div`, and its name is a real `<button>` only when it can expand: one button around
 * the whole row cannot hold the row's own action buttons.
 */

import { visiblePaths } from '@renderer/features/modals/collection/schemaModal/schemaModal.helpers';
import type {
  SchemaModalController as Controller,
  FieldFilter
} from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import type { SchemaField, SchemaValueEdit } from '@shared/connectionTypes';
import { curationFor, dotPath } from '@shared/schemaCuration';
import { isMixed, percentLabel, presenceOf, typeShares } from '@shared/schemaSummary';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdAdd,
  MdChevronRight,
  MdClose,
  MdContentCopy,
  MdExpandMore,
  MdInput,
  MdPushPin
} from 'react-icons/md';
import { IndexBadge, MixedBadge, PresenceCell, TypeBadge, ValuesBadge } from './schemaModal.parts';

const CHIPS: { key: FieldFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'sparse', label: 'Sparse' },
  { key: 'mixed', label: 'Mixed types' },
  { key: 'values', label: 'With values' },
  { key: 'indexed', label: 'Indexed' }
];

/** A SQL column has one type and no index in the analysis: two chips would always be empty. */
const SQL_CHIPS = CHIPS.filter((chip) => chip.key !== 'mixed' && chip.key !== 'indexed').map(
  (chip) => (chip.key === 'sparse' ? { ...chip, label: 'Has NULLs' } : chip)
);

/** The line of a column whose statistics this login cannot know. */
const STATS_UNKNOWN_TEXT = 'Statistics unknown: this login gets NaN and infinity as NULL';

/** A SQL column's NULLs, distinct values and range in the sample. */
const SqlColumnStats = ({ field }: { field: SchemaField }) => {
  if (field.statsUnknown) {
    return (
      <div
        className="ml-8 -mt-0.5 mb-1 text-11 text-foreground-tertiary"
        data-testid="schema-sql-stats-unknown"
      >
        {STATS_UNKNOWN_TEXT}
      </div>
    );
  }
  const parts = [
    `${(field.nulls ?? 0).toLocaleString()} NULL`,
    `${(field.distinct ?? 0).toLocaleString()} distinct`
  ];
  const range =
    field.min !== undefined && field.max !== undefined
      ? field.min === field.max
        ? field.min
        : `${field.min} to ${field.max}`
      : null;
  return (
    <div className="ml-8 -mt-0.5 mb-1 flex flex-wrap items-center gap-x-2 text-11 text-foreground-tertiary">
      <span>{parts.join(' · ')}</span>
      {range && (
        <span
          className="font-mono truncate max-w-full"
          title={range}
          data-testid="schema-sql-range"
        >
          {range}
        </span>
      )}
    </div>
  );
};

type TreeContext = {
  ctrl: Controller;
  visible: Set<string>;
  searching: boolean;
};

const ActionButton = ({
  label,
  onClick,
  children
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="w-6 h-6 shrink-0 flex items-center justify-center rounded border border-[var(--color-border-control)] bg-background-secondary text-foreground-tertiary hover:text-foreground-secondary hover:bg-hover"
  >
    {children}
  </button>
);

/** The value chips under a field, with their share of the values seen, and the user's additions. */
const ValueList = ({
  field,
  path,
  ctrl,
  adding,
  onAddingChange
}: {
  field: SchemaField;
  path: string[];
  ctrl: Controller;
  adding: boolean;
  onAddingChange: (value: boolean) => void;
}) => {
  // A SQL analysis has no curation: its values are read-only.
  const readOnly = ctrl.sqlEngine !== null;
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const cancelAdding = () => {
    setDraft('');
    onAddingChange(false);
  };
  // The open field takes Escape before the Schema view around it, so cancelling a value does not
  // close the view (`keybindings/escapeClaims.ts`). The `onKeyDown` below stays for a field
  // rendered with no keybinding dispatcher.
  useEscapeClaim(adding, () => {
    cancelAdding();
    return true;
  });

  const counts = useMemo(() => {
    const byValue = new Map<string, number>();
    for (const value of field.values ?? []) {
      byValue.set(value.value, (byValue.get(value.value) ?? 0) + value.count);
    }
    return byValue;
  }, [field.values]);
  const seen = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const edits = new Map<string, SchemaValueEdit>(
    (curationFor(ctrl.curation, path)?.edits ?? []).map((edit) => [edit.value, edit])
  );

  const submit = () => {
    const value = draft.trim();
    if (value && !(field.enumValues ?? []).includes(value)) {
      ctrl.editCuration({ kind: 'addValue', path, value });
    }
    setDraft('');
    onAddingChange(false);
  };

  return (
    <div className="ml-10 mt-0.5 mb-1.5 flex flex-wrap items-center gap-1.5 font-mono text-11">
      {(field.enumValues ?? []).map((value) => {
        const edit = edits.get(value);
        const added = edit?.kind === 'add';
        const count = counts.get(value);
        return (
          <span
            key={value}
            className="group inline-flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded border border-border bg-background-tertiary text-foreground-secondary"
            style={
              added
                ? {
                    borderColor: 'color-mix(in srgb, var(--color-primary) 50%, transparent)',
                    backgroundColor: 'color-mix(in srgb, var(--color-primary) 10%, transparent)'
                  }
                : undefined
            }
          >
            {added && <MdPushPin size={11} className="text-primary" aria-hidden="true" />}
            <span className="truncate max-w-48" title={value}>
              {value}
            </span>
            {added ? (
              <span className="font-sans text-10 text-primary">
                {edit?.legacy ? 'kept from before' : 'added by you'}
              </span>
            ) : (
              count !== undefined &&
              seen > 0 && (
                <span className="font-sans text-10 text-foreground-tertiary px-1 rounded bg-background-secondary">
                  {percentLabel(count, seen)}
                </span>
              )
            )}
            {!readOnly && (
              <button
                type="button"
                aria-label={`Remove ${value}`}
                title={added ? 'Remove your addition' : 'Stop offering this value'}
                onClick={() => ctrl.editCuration({ kind: 'removeValue', path, value })}
                className="opacity-0 group-hover:opacity-70 focus:opacity-100 hover:!opacity-100 text-foreground-tertiary"
              >
                <MdClose size={11} />
              </button>
            )}
          </span>
        );
      })}
      {adding ? (
        <input
          autoComplete="off"
          ref={inputRef}
          aria-label={`Add a value to ${dotPath(path)}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
            if (event.key === 'Escape') cancelAdding();
          }}
          onBlur={submit}
          placeholder="value"
          className="w-28 px-1.5 py-0.5 rounded border border-primary bg-transparent text-foreground outline-none"
        />
      ) : readOnly ? null : (
        <button
          type="button"
          onClick={() => onAddingChange(true)}
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-dashed border-[var(--color-border-control)] font-sans text-foreground-tertiary hover:border-primary hover:text-primary"
        >
          <MdAdd size={12} aria-hidden="true" />
          Add value
        </button>
      )}
    </div>
  );
};

const FieldRow = ({
  field,
  parent,
  path,
  depth,
  tree
}: {
  field: SchemaField;
  parent: SchemaField | undefined;
  path: string[];
  depth: number;
  tree: TreeContext;
}) => {
  const { ctrl } = tree;
  const hasNested = (field.nested?.length ?? 0) > 0;
  const hasValues = (field.enumValues?.length ?? 0) > 0;
  const scalar = !hasNested && !field.types.every((type) => type === 'object');
  const [expanded, setExpanded] = useState(depth < 2 && (hasNested || hasValues));
  const [adding, setAdding] = useState(false);
  const key = JSON.stringify(path);

  // A search that matches something inside opens the row, and leaves it open.
  useEffect(() => {
    if (tree.searching && hasNested) setExpanded(true);
  }, [tree.searching, hasNested]);

  if (!tree.visible.has(key)) return null;

  const presence = presenceOf(field, parent, ctrl.schema?.sampleSize ?? 0);
  const shares = typeShares(field);
  const showShares = field.types.length > 1 && field.typeCounts !== undefined;
  const indexNames = ctrl.indexesByPath.get(dotPath(path));
  const mode = curationFor(ctrl.curation, path)?.mode;
  const expandable = hasNested || hasValues || adding;
  const open = expanded || adding;
  const emptyShare =
    field.emptyArrays && field.present ? percentLabel(field.emptyArrays, field.present) : null;

  return (
    <div>
      <div
        className={`group flex flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-2 rounded hover:bg-hover focus-within:bg-hover ${depth > 0 ? 'pl-6' : 'pl-2'}`}
      >
        <div className="flex-1 min-w-48 flex flex-wrap items-center gap-2">
          {expandable ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => (adding ? setAdding(false) : setExpanded(!expanded))}
              className="flex items-center gap-2 min-w-0 text-left"
            >
              <span className="w-4 shrink-0 text-foreground-secondary">
                {open ? <MdExpandMore size={16} /> : <MdChevronRight size={16} />}
              </span>
              <span className="font-mono text-xs text-foreground truncate" title={dotPath(path)}>
                {field.name}
              </span>
            </button>
          ) : (
            <span className="flex items-center gap-2 min-w-0">
              <span className="w-4 shrink-0" />
              <span className="font-mono text-xs text-foreground truncate" title={dotPath(path)}>
                {field.name}
              </span>
            </span>
          )}
          {hasValues && <ValuesBadge count={field.enumValues?.length ?? 0} />}
          {mode && (
            <span
              className="px-1 rounded text-10 leading-4 border border-dashed text-foreground-tertiary border-border whitespace-nowrap"
              title={
                mode === 'always'
                  ? 'Always collects values (your rule)'
                  : 'Never collects values (your rule)'
              }
            >
              {mode}
            </span>
          )}
          {indexNames && <IndexBadge names={indexNames} />}
          {isMixed(field) && <MixedBadge />}
          {field.items !== undefined && hasNested && (
            <span className="text-11 text-foreground-tertiary whitespace-nowrap">
              {field.items.toLocaleString()} items
            </span>
          )}
          <span className="flex-1" />
          <span className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
            <ActionButton label={`Copy ${dotPath(path)}`} onClick={() => ctrl.copyPath(path)}>
              <MdContentCopy size={12} />
            </ActionButton>
            {ctrl.canInsert && (
              <ActionButton label="Insert into query" onClick={() => ctrl.insertPath(path)}>
                <MdInput size={12} />
              </ActionButton>
            )}
            {scalar && !hasValues && !adding && mode !== 'never' && ctrl.sqlEngine === null && (
              <ActionButton label="Add a value" onClick={() => setAdding(true)}>
                <MdAdd size={12} />
              </ActionButton>
            )}
          </span>
        </div>
        <div className="w-72 max-w-full flex flex-wrap items-center gap-1">
          {shares.map((share) => (
            <TypeBadge key={share.type} share={share} showShare={showShares} />
          ))}
          {emptyShare && (
            <span className="text-11 text-foreground-tertiary">{emptyShare} empty</span>
          )}
        </div>
        <div className="w-32 max-w-full flex justify-end">
          {/* NaN and infinity came as NULL: the share of rows that are not NULL is unknown. */}
          {!field.statsUnknown && (
            <PresenceCell presence={presence} rows={ctrl.sqlEngine !== null} />
          )}
        </div>
      </div>

      {ctrl.sqlEngine !== null && (field.distinct !== undefined || field.statsUnknown) && (
        <SqlColumnStats field={field} />
      )}

      {open && (hasValues || adding) && (
        <ValueList
          field={field}
          path={path}
          ctrl={ctrl}
          adding={adding}
          onAddingChange={setAdding}
        />
      )}

      {open && hasNested && (
        <div className="ml-4 border-l border-border">
          {field.nested?.map((child) => (
            <FieldRow
              key={child.name}
              field={child}
              parent={field}
              path={[...path, child.name]}
              depth={depth + 1}
              tree={tree}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const FieldsView = ({ ctrl }: { ctrl: Controller }) => {
  const schema = ctrl.schema;
  const indexed = useMemo(() => new Set(ctrl.indexesByPath.keys()), [ctrl.indexesByPath]);
  const visible = useMemo(
    () =>
      schema
        ? visiblePaths(schema.fields, {
            filter: ctrl.filter,
            term: ctrl.searchTerm.trim(),
            sampleSize: schema.sampleSize,
            indexed
          })
        : new Set<string>(),
    [schema, ctrl.filter, ctrl.searchTerm, indexed]
  );
  if (!schema) return null;
  const summary = ctrl.summary;
  const counts: Record<FieldFilter, number> = {
    all: summary?.fields ?? 0,
    sparse: summary?.sparse ?? 0,
    mixed: summary?.mixed ?? 0,
    values: summary?.withValues ?? 0,
    indexed: summary?.indexed ?? 0
  };
  const tree: TreeContext = { ctrl, visible, searching: ctrl.searchTerm.trim() !== '' };

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-2">
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <SearchInput
          aria-label="Filter fields"
          placeholder={
            ctrl.sqlEngine ? 'Filter by column, type or value' : 'Filter by name, type or value'
          }
          value={ctrl.searchTerm}
          onChange={(event) => ctrl.setSearchTerm(event.target.value)}
          onClear={() => ctrl.setSearchTerm('')}
          wrapperClassName="flex-1 min-w-48"
        />
        {/* Five segments do not fit a narrow modal and a segmented group cannot wrap, so the
            group scrolls sideways there. */}
        <div className="min-w-0 max-w-full overflow-x-auto">
          <SegmentedGroup
            ariaLabel="Show fields"
            size="sm"
            options={(ctrl.sqlEngine ? SQL_CHIPS : CHIPS).map((chip) => ({
              key: chip.key,
              label: chip.label,
              badge: <span className="text-foreground-tertiary">{counts[chip.key]}</span>,
              disabled: chip.key !== 'all' && counts[chip.key] === 0
            }))}
            value={ctrl.filter}
            onChange={ctrl.setFilter}
            testIdPrefix="schema-filter"
          />
        </div>
      </div>

      {schema.version !== 2 && (
        <p className="shrink-0 m-0 text-11 text-foreground-tertiary">
          Analyzed before types and values were counted. Re-analyze to see their shares.
        </p>
      )}
      {schema.pathLimit !== undefined && (
        <p className="shrink-0 m-0 text-11 text-foreground-tertiary">
          Stopped at {schema.pathLimit.toLocaleString()} fields. The keys of this collection look
          like data, so not every field is listed.
        </p>
      )}
      {schema.columnLimit !== undefined && (
        <p className="shrink-0 m-0 text-11 text-foreground-tertiary">
          The table has more columns than the analysis describes: it shows the first{' '}
          {schema.columnLimit.toLocaleString()}.
        </p>
      )}

      <div
        data-testid="schema-field-tree"
        className="rounded-lg border border-border bg-background-secondary flex-1 min-h-0 overflow-auto"
      >
        <div className="sticky top-0 z-[1] flex items-center gap-3 px-4 py-1.5 border-b border-border bg-background-secondary text-10 font-semibold tracking-wider text-foreground-tertiary">
          <span className="flex-1">{ctrl.sqlEngine ? 'COLUMN' : 'FIELD'}</span>
          <span className="w-72 shrink-0">{ctrl.sqlEngine ? 'TYPE' : 'TYPES'}</span>
          <span className="w-32 shrink-0 text-right">
            {ctrl.sqlEngine ? 'NOT NULL' : 'PRESENT'}
          </span>
        </div>
        <div className="p-2">
          {visible.size === 0 ? (
            <p className="m-0 py-6 text-center text-xs text-foreground-tertiary">
              No field matches.
            </p>
          ) : (
            schema.fields.map((field) => (
              <FieldRow
                key={field.name}
                field={field}
                parent={undefined}
                path={[field.name]}
                depth={0}
                tree={tree}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
};
