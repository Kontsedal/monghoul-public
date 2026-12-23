import { getSuggestedFakerMethods } from '@renderer/features/modals/dataTransfer/fakerMappings';
import {
  ALL_TYPES,
  PRIMITIVE_TYPES
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.helpers';
import type { SqlGenerateRowInfo } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { getMongoTypeColorCSS } from '@renderer/theme';
import type { SqlGenerateSource } from '@shared/providers/sql/sqlGenerate';
import type { FieldNode, FieldType } from '@shared/types';
import {
  MdAdd,
  MdChevronRight,
  MdDataArray,
  MdDataObject,
  MdDelete,
  MdExpandMore,
  MdNumbers,
  MdSchedule,
  MdTextFields,
  MdToggleOn,
  MdVpnKey
} from 'react-icons/md';
import {
  SOURCE_TEXT,
  SqlColumnFacts,
  SqlColumnName,
  SqlColumnType
} from './generateDataModal.sqlRow';
import { ValueConfigEditor } from './generateDataModal.valueEditors';

const TYPE_ICONS: Record<FieldType, React.ComponentType<{ size?: number; className?: string }>> = {
  string: MdTextFields,
  number: MdNumbers,
  boolean: MdToggleOn,
  date: MdSchedule,
  objectId: MdVpnKey,
  object: MdDataObject,
  array: MdDataArray
};

const getTypeColor = (type: FieldType): string => {
  return getMongoTypeColorCSS(type);
};

/**
 * Every row in this pane, collapsed or expanded, is laid on THIS grid, so the columns line up
 * whether or not a row is open.
 *
 * The columns are disclosure, enabled, type glyph, name, type, delete. Only NAME flexes, so a
 * narrow pane squeezes the one control that can give way and the row cannot overflow.
 */
const ROW_GRID =
  'grid items-center gap-x-1.5 gap-y-1 ' +
  'grid-cols-[1rem_1rem_0.875rem_minmax(0,1fr)_7rem_1.75rem] ' +
  '@max-[300px]:grid-cols-[1rem_1rem_0.875rem_minmax(0,1fr)_1.75rem]';

/**
 * Below 300px the type select takes a line of its own, under the name.
 *
 * 300px is derived: the five fixed columns are 186px, five gaps are 30px and the row's padding is
 * 12px, so 228px is spoken for and a name box under about 80px stops being a name box. Below the
 * floor the row shows a field, its state and its name, with the type on the next line.
 *
 * `decisions/no-width-may-break-the-content.md` is the rule.
 */
const NARROW_TYPE = '@max-[300px]:col-start-4 @max-[300px]:col-span-2 @max-[300px]:row-start-2';
const NARROW_DELETE = '@max-[300px]:col-start-5 @max-[300px]:row-start-1';

/**
 * The well's own two columns: a label, and the controls it names.
 *
 * `3rem` is set by `Element`, the longest label at `text-10`. The well starts at `ROW_GRID`'s NAME
 * column, so a field's settings begin exactly under its name rather than at a third indent.
 */
const WELL_GRID = 'grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 py-1';

/**
 * One labelled line inside a well, and every setting is one of these, so the well has one grammar.
 * A label costs 48px of a column that is already there.
 */
const WellRow = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <>
    {/* `self-start pt-1.5` rather than centred: the control half can wrap to two lines, and a
        centred label then floats between them instead of naming the first one. */}
    <span
      className="text-10 truncate self-start pt-1.5"
      style={{ color: 'var(--color-foreground-tertiary)' }}
    >
      {label}
    </span>
    {/* `flex-wrap` is scoped HERE rather than on the field row. Anchoring the well to the name
        column leaves the value line little room, and three selects in it would truncate
        `Database IDs` and `MongoDB ObjectId`. Wrapping keeps the words and the grid; the row
        above cannot overflow, because only its name column flexes. */}
    <div className="flex flex-wrap items-center gap-1.5 min-w-0">{children}</div>
  </>
);

/**
 * The child list an object or an array-of-object opens, with its own Add.
 *
 * It spans BOTH of `WELL_GRID`'s columns rather than sitting in the control column, because a
 * child is a full row of its own and squeezing it into the right-hand column would start a fourth
 * indent. Its rows take `ROW_GRID`, so they line up with the top-level list one step in.
 */
const ChildList = ({
  label,
  nodes,
  onAdd,
  disabled,
  expandedNodes,
  onToggleExpanded,
  onUpdate,
  onDelete,
  onAddChild
}: {
  label: string;
  /** Named `nodes` rather than `children`: `children` is React's own slot, and Biome says so. */
  nodes: FieldNode[] | undefined;
  onAdd: () => void;
  disabled: boolean;
  expandedNodes: Set<string>;
  onToggleExpanded: (id: string) => void;
  onUpdate: (id: string, updates: Partial<FieldNode>) => void;
  onDelete: (id: string) => void;
  onAddChild: (parentId: string, insertInArray?: boolean) => void;
}) => (
  <div className="col-span-2 mt-0.5">
    <div className="flex items-center justify-between gap-2 pb-0.5">
      <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {label}
      </span>
      {/* `sm` is the size every other control in this pane takes. The button carries an accessible
          name, because its only child is an icon. */}
      <Button
        onClick={onAdd}
        size="sm"
        variant="secondary"
        disabled={disabled}
        aria-label={`Add field to ${label.toLowerCase()}`}
      >
        <MdAdd size={12} />
      </Button>
    </div>
    {nodes?.map((child) => (
      <FieldNodeRow
        key={child.id}
        node={child}
        expanded={expandedNodes.has(child.id)}
        expandedNodes={expandedNodes}
        onToggleExpanded={onToggleExpanded}
        onUpdate={onUpdate}
        onDelete={onDelete}
        onAddChild={onAddChild}
        disabled={disabled}
      />
    ))}
    {(!nodes || nodes.length === 0) && (
      <div className="text-10 py-1" style={{ color: 'var(--color-foreground-tertiary)' }}>
        No fields
      </div>
    )}
  </div>
);

interface FieldNodeRowProps {
  node: FieldNode;
  expanded: boolean;
  expandedNodes: Set<string>;
  onToggleExpanded: (id: string) => void;
  onUpdate: (id: string, updates: Partial<FieldNode>) => void;
  onDelete: (id: string) => void;
  onAddChild: (parentId: string, insertInArray?: boolean) => void;
  disabled: boolean;
  /**
   * A SQL column's facts: the name and the type are fixed, the row has no delete,
   * a locked column cannot be turned on, and the well offers the column's sources.
   */
  sql?: SqlGenerateRowInfo | undefined;
  onSourceChange?: (id: string, source: SqlGenerateSource) => void;
}

export const FieldNodeRow = ({
  node,
  expanded,
  expandedNodes,
  onToggleExpanded,
  onUpdate,
  onDelete,
  onAddChild,
  disabled,
  sql,
  onSourceChange
}: FieldNodeRowProps) => {
  const Icon = TYPE_ICONS[node.type] || MdTextFields;
  const iconColorStyle = { color: getTypeColor(node.type) };
  const canExpand =
    (sql === undefined || sql.locked === null) &&
    (node.type === 'object' || node.type === 'array' || PRIMITIVE_TYPES.includes(node.type));
  /** A SQL column whose value comes from a count up or a parent row has no value editor. */
  const generated = sql === undefined || sql.source === 'value';

  const handleTypeChange = (newType: FieldType) => {
    const updates: Partial<FieldNode> = { type: newType };
    const oldType = node.type;

    if (PRIMITIVE_TYPES.includes(newType)) {
      // Preserve valueConfig when switching between compatible primitive types
      // (both faker-based), only reset when switching to/from number (range-based)
      const needsReset =
        !PRIMITIVE_TYPES.includes(oldType) ||
        (newType === 'number' && oldType !== 'number') ||
        (newType !== 'number' && oldType === 'number');

      if (needsReset) {
        if (newType === 'number') {
          updates.valueConfig = {
            mode: 'range',
            numberRange: { min: 0, max: 100, decimals: 0 }
          };
        } else {
          const suggestions = getSuggestedFakerMethods(
            newType === 'date' ? 'Date' : newType === 'objectId' ? 'ObjectId' : newType,
            node.name
          );
          const defaultSuggestion = suggestions[0];
          updates.valueConfig = {
            mode: 'faker',
            fakerCategory: defaultSuggestion?.category || 'lorem',
            fakerMethod: defaultSuggestion?.method || 'word'
          };
        }
      }
      // else: keep existing valueConfig (e.g. string→date preserves faker settings)
      updates.children = undefined;
      updates.arrayConfig = undefined;
    } else if (newType === 'object') {
      updates.valueConfig = undefined;
      updates.children = node.children || [];
      updates.arrayConfig = undefined;
    } else if (newType === 'array') {
      updates.valueConfig = undefined;
      updates.children = undefined;
      // Preserve arrayConfig when switching back to array
      if (!node.arrayConfig) {
        updates.arrayConfig = {
          minLength: 1,
          maxLength: 5,
          elementType: 'string',
          elementValueConfig: {
            mode: 'faker',
            fakerCategory: 'lorem',
            fakerMethod: 'word'
          }
        };
      }
    }

    onUpdate(node.id, updates);
  };

  return (
    /*
      `@container` on the row's own wrapper rather than on the pane, so a row measures the box it
      is actually in. A nested child sits inside a well that is narrower than the pane, and a
      query against the pane would tell it there is room that its own parent does not have.
    */
    <div className="@container">
      <div
        className={`${ROW_GRID} px-1.5 py-1 rounded ${
          node.enabled ? 'hover:bg-hover' : 'opacity-50'
        }`}
        // Named after the field, because that is what a caller means. `node.id` is generated per
        // session and says nothing to anyone reading the selector.
        data-testid={`generate-field-${node.name}`}
      >
        <button
          type="button"
          onClick={() => onToggleExpanded(node.id)}
          className="w-4 h-4 flex items-center justify-center shrink-0 text-foreground-tertiary enabled:hover:text-foreground-secondary"
          disabled={!canExpand}
          aria-expanded={canExpand ? expanded : undefined}
          aria-label="Toggle field expansion"
          data-testid={`generate-field-expand-${node.name}`}
        >
          {canExpand && (expanded ? <MdExpandMore size={14} /> : <MdChevronRight size={14} />)}
        </button>

        <div className="shrink-0">
          <Checkbox
            checked={node.enabled}
            onChange={(checked) => onUpdate(node.id, { enabled: checked })}
            disabled={disabled || (sql !== undefined && sql.locked !== null)}
            size="sm"
            data-testid={`generate-field-enabled-${node.name}`}
          />
        </div>

        <span className="shrink-0" style={iconColorStyle}>
          <Icon size={14} />
        </span>

        {/* Name — the only column that flexes, so it is the one that gives way on a narrow
            pane. It was a fixed `w-36` beside five other fixed widths, which is what made the row
            need a wrap backstop. `minmax(0,1fr)` cannot overflow. */}
        {sql ? (
          <SqlColumnName name={node.name} />
        ) : (
          <Input
            value={node.name}
            onChange={(e) => onUpdate(node.id, { name: e.target.value })}
            inputSize="sm"
            className="w-full"
            wrapperClassName="min-w-0"
            disabled={disabled}
          />
        )}

        {/* Type — a fixed 7rem column, and a line of its own below the floor. `Objectid` is the
            longest option and the select truncates inside itself. */}
        {sql ? (
          <SqlColumnType info={sql} className={NARROW_TYPE} />
        ) : (
          <Select
            value={node.type}
            onChange={(value) => handleTypeChange(value as FieldType)}
            selectSize="sm"
            className={`w-full ${NARROW_TYPE}`}
            disabled={disabled}
            options={ALL_TYPES.map((t) => ({
              value: t,
              label: t.charAt(0).toUpperCase() + t.slice(1)
            }))}
          />
        )}

        {/*
          GHOST, not `danger`. The danger variant is a red-bordered box, and there is one of these
          on every field: a column of outlined red rectangles is the loudest thing in the modal.
          Ghost reddens under the pointer, where the intent is actually being expressed.
        */}
        {sql ? (
          // A column cannot be deleted; the cell stays so the columns line up.
          <span aria-hidden="true" className={NARROW_DELETE} />
        ) : (
          <Button
            onClick={() => onDelete(node.id)}
            variant="ghost"
            size="sm"
            className={`w-7 h-7 p-0 enabled:hover:text-error ${NARROW_DELETE}`}
            disabled={disabled}
            aria-label="Delete field"
          >
            <MdDelete size={14} />
          </Button>
        )}
      </div>

      {/* A SQL column's chips start under its name, as the well does. */}
      {sql && (sql.chips.length > 0 || sql.locked !== null) && (
        <div className={`${ROW_GRID} px-1.5`}>
          <div className="col-start-4 col-span-3 @max-[300px]:col-start-1 @max-[300px]:col-span-5 min-w-0">
            <SqlColumnFacts info={sql} />
          </div>
        </div>
      )}

      {expanded && (
        /*
          The well is a SECOND grid on the same template, so its one item starts exactly at the
          NAME column of the row above it. That is what makes a field's settings sit under the
          field's name instead of at an indent of their own. Both grids are siblings of equal
          width with equal padding, so `1fr` resolves to the same number in each.

          ONE grouping mark: the tint defines the region. `rounded-md` is the CONTROL tier, which
          is what a surface nested inside the pane takes.
        */
        <div className={`${ROW_GRID} px-1.5`}>
          {/* Below the row's floor the well takes the WHOLE row instead of starting at the name
              column. Starting there costs 78px, and alignment is only worth paying for while
              there is a column to align to: below the floor the row has already restacked. */}
          <div className="col-start-4 col-span-3 @max-[300px]:col-start-1 @max-[300px]:col-span-5 mt-0.5 mb-1.5 px-2 rounded-md bg-background-secondary">
            <div className={WELL_GRID}>
              {sql && sql.sources.length > 1 && (
                <WellRow label="Source">
                  <Select
                    value={sql.source}
                    onChange={(value) => onSourceChange?.(node.id, value as SqlGenerateSource)}
                    selectSize="sm"
                    className="w-32"
                    disabled={disabled}
                    options={sql.sources}
                    data-testid={`generate-source-${node.name}`}
                  />
                </WellRow>
              )}
              {sql && sql.source !== 'value' && (
                <WellRow label="Value">
                  <span
                    className="text-10 py-1"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    {SOURCE_TEXT[sql.source]}
                  </span>
                </WellRow>
              )}

              {generated && PRIMITIVE_TYPES.includes(node.type) && node.valueConfig && (
                <WellRow label="Value">
                  <ValueConfigEditor
                    config={node.valueConfig}
                    type={node.type}
                    onChange={(config) => onUpdate(node.id, { valueConfig: config })}
                    disabled={disabled}
                    field={node.name}
                  />
                </WellRow>
              )}

              {/* Array config. A SQL array column (`T[]`) fixes its element type:
                  an `integer[]` takes integers, so its element select is locked. */}
              {generated && node.type === 'array' && node.arrayConfig && (
                <ArrayConfigEditor
                  config={node.arrayConfig}
                  elementLocked={sql !== undefined}
                  nodeId={node.id}
                  expandedNodes={expandedNodes}
                  onToggleExpanded={onToggleExpanded}
                  onChange={(config) => onUpdate(node.id, { arrayConfig: config })}
                  onUpdate={onUpdate}
                  onDelete={onDelete}
                  onAddChild={onAddChild}
                  disabled={disabled}
                />
              )}

              {/* Object children: a json or jsonb column's sub-tree too, whose
                  fields the user adds, renames, retypes and deletes as MongoDB's. */}
              {generated && node.type === 'object' && (
                <ChildList
                  label="Fields"
                  nodes={node.children}
                  onAdd={() => onAddChild(node.id)}
                  disabled={disabled}
                  expandedNodes={expandedNodes}
                  onToggleExpanded={onToggleExpanded}
                  onUpdate={onUpdate}
                  onDelete={onDelete}
                  onAddChild={onAddChild}
                />
              )}

              {/* Null rate is LAST for every type: it is a modifier on whatever the lines above
                  produce, so it reads last. */}
              <WellRow label="Null %">
                <Input
                  type="number"
                  value={node.nullProbability}
                  onChange={(e) =>
                    onUpdate(node.id, {
                      nullProbability: Math.min(100, Math.max(0, Number(e.target.value) || 0))
                    })
                  }
                  min="0"
                  max="100"
                  inputSize="sm"
                  wrapperClassName="w-16 shrink-0"
                  // A NOT NULL column takes no NULL, nor does one column of a compound foreign
                  // key's parent row.
                  disabled={disabled || sql?.nullLocked === true}
                  data-testid={`generate-null-${node.name}`}
                />
                {sql?.nullLockReason && (
                  <span
                    className="text-10 min-w-0"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                    data-testid={`generate-null-reason-${node.name}`}
                  >
                    {sql.nullLockReason}
                  </span>
                )}
              </WellRow>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface ArrayConfigEditorProps {
  config: NonNullable<FieldNode['arrayConfig']>;
  /** The element type is the column's (a SQL `T[]`), so the select cannot change it. */
  elementLocked?: boolean;
  nodeId: string;
  expandedNodes: Set<string>;
  onToggleExpanded: (id: string) => void;
  onChange: (config: NonNullable<FieldNode['arrayConfig']>) => void;
  onUpdate: (id: string, updates: Partial<FieldNode>) => void;
  onDelete: (id: string) => void;
  onAddChild: (parentId: string, insertInArray?: boolean) => void;
  disabled: boolean;
}

const ArrayConfigEditor = ({
  config,
  elementLocked = false,
  nodeId,
  expandedNodes,
  onToggleExpanded,
  onChange,
  onUpdate,
  onDelete,
  onAddChild,
  disabled
}: ArrayConfigEditorProps) => {
  const handleElementTypeChange = (newType: FieldType) => {
    const updates: Partial<typeof config> = { elementType: newType };

    if (PRIMITIVE_TYPES.includes(newType)) {
      if (newType === 'number') {
        updates.elementValueConfig = {
          mode: 'range',
          numberRange: { min: 0, max: 100, decimals: 0 }
        };
      } else {
        // No field name: the element type belongs to the ARRAY, and `tags: string[]` says
        // nothing about what one tag is. Type suggestion only, deliberately.
        const suggestions = getSuggestedFakerMethods(
          newType === 'date' ? 'Date' : newType === 'objectId' ? 'ObjectId' : newType
        );
        const defaultSuggestion = suggestions[0];
        updates.elementValueConfig = {
          mode: 'faker',
          fakerCategory: defaultSuggestion?.category || 'lorem',
          fakerMethod: defaultSuggestion?.method || 'word'
        };
      }
      updates.elementChildren = undefined;
    } else if (newType === 'object') {
      updates.elementValueConfig = undefined;
      updates.elementChildren = config.elementChildren || [];
    }

    // A per-position list was written for the OLD element type and its ranges mean nothing under
    // the new one, so it goes with the type rather than lingering as a silent override.
    updates.elementValueConfigByIndex = undefined;

    onChange({ ...config, ...updates });
  };

  /*
    Every line here is a `WellRow`, so the array's settings share the label column with the
    primitive's `Value` and with `Null %`.

    This returns a FRAGMENT rather than a wrapper, because its rows are cells of the well's grid
    and a wrapper would take them out of it.
  */
  return (
    <>
      <WellRow label="Length">
        <Input
          type="number"
          value={config.minLength}
          onChange={(e) => {
            const min = Math.max(0, Number(e.target.value) || 0);
            onChange({ ...config, minLength: min, maxLength: Math.max(min, config.maxLength) });
          }}
          inputSize="sm"
          wrapperClassName="w-14 shrink-0"
          min="0"
          disabled={disabled}
          aria-label="Minimum length"
        />
        <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          –
        </span>
        <Input
          type="number"
          value={config.maxLength}
          onChange={(e) => {
            const max = Math.max(config.minLength, Number(e.target.value) || 0);
            onChange({ ...config, maxLength: max });
          }}
          inputSize="sm"
          wrapperClassName="w-14 shrink-0"
          min={config.minLength}
          disabled={disabled}
          aria-label="Maximum length"
        />
      </WellRow>

      <WellRow label="Element">
        <Select
          value={config.elementType}
          onChange={(value) => handleElementTypeChange(value as FieldType)}
          selectSize="sm"
          className="w-24"
          disabled={disabled || elementLocked}
          options={[...PRIMITIVE_TYPES, 'object'].map((t) => ({
            value: t,
            label: t.charAt(0).toUpperCase() + t.slice(1)
          }))}
        />
      </WellRow>

      {/*
        Primitive element config.

        A tuple gets one editor per position. `elementValueConfigByIndex` is what the generator
        reads for those positions, so showing the shared `elementValueConfig` here would show a
        range that is not the one being used — the modal would disagree with the documents.
      */}
      {PRIMITIVE_TYPES.includes(config.elementType) &&
        /* A tuple's position number IS its label, so it goes in the label column rather than
           beside the controls behind an `ml-3` of its own. */
        config.elementValueConfigByIndex?.map((positionConfig, index) => (
          <WellRow key={index} label={`${index + 1}.`}>
            <ValueConfigEditor
              config={positionConfig}
              type={config.elementType}
              onChange={(valueConfig) =>
                onChange({
                  ...config,
                  elementValueConfigByIndex: config.elementValueConfigByIndex?.map((c, i) =>
                    i === index ? valueConfig : c
                  )
                })
              }
              disabled={disabled}
            />
          </WellRow>
        ))}

      {PRIMITIVE_TYPES.includes(config.elementType) &&
        !config.elementValueConfigByIndex &&
        config.elementValueConfig && (
          <WellRow label="Value">
            <ValueConfigEditor
              config={config.elementValueConfig}
              type={config.elementType}
              onChange={(valueConfig) => onChange({ ...config, elementValueConfig: valueConfig })}
              disabled={disabled}
            />
          </WellRow>
        )}

      {/* Object children: the same `ChildList` an object field opens, so an array OF objects and
          a plain object present their children identically. */}
      {config.elementType === 'object' && (
        <ChildList
          label="Fields"
          nodes={config.elementChildren}
          onAdd={() => onAddChild(nodeId, true)}
          disabled={disabled}
          expandedNodes={expandedNodes}
          onToggleExpanded={onToggleExpanded}
          onUpdate={onUpdate}
          onDelete={onDelete}
          onAddChild={onAddChild}
        />
      )}
    </>
  );
};
