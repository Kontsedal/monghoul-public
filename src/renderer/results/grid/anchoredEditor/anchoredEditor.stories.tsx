/**
 * The anchored editor's design scenes. Not whole-app scenes (those are in
 * `stories/tabViews.stories.tsx`): these hold each state of the layer still, MongoDB's included,
 * with the real components over a frozen grid built from the app's grid parts. The anchor is
 * measured by `useAnchoredLayer` and placed by `placeLayer`, as in the app.
 */

import { SQL_DATE_TEXT } from '@renderer/features/sqlQuery/edit/sqlDateText';
import { DateCalendar, useDateCalendar } from '@renderer/results/components/edit/dateCalendar';
import {
  type EditInputType,
  type EditTypeOption,
  EnumOptionList,
  MONGO_TYPE_OPTIONS
} from '@renderer/results/components/edit/editInputs';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import { TableHeaderRow } from '@renderer/results/views/tableView/tableHeaderRow';
import { INDEX_COL_WIDTH, ROW_HEIGHT } from '@renderer/results/views/tableView/tableView.types';
import { TreeRow } from '@renderer/results/views/treeView/treeRow';
import { injectStyles } from '@renderer/results/views/treeView/treeView.styles';
import type { FlatRow } from '@renderer/results/views/treeView/treeView.types';
import { getMongoTypeColorCSS } from '@renderer/theme';
import { cn } from '@renderer/utils/cn';
import type { Meta, StoryObj } from '@storybook/react';
import type { VirtualItem } from '@tanstack/react-virtual';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { ExpandedGridRow } from '../expandedGridRow';
import { GridRow } from '../gridRow';
import { InCellEditor } from '../inCellEditor';
import { GridRowFrame, ResultGridShell } from '../resultGridShell';
import { AnchoredEditor, editHint, type LayerRect } from './anchoredEditor';
import { BooleanField, CellFrame, TextBoxField } from './layerFields';
import { type EditCommit, EditToolbar } from './toolbar';
import { type LayerPlace, useAnchoredLayer } from './useAnchorRect';

const meta: Meta = {
  title: 'Components/Anchored Editor',
  parameters: { layout: 'padded' }
};
export default meta;
type Story = StoryObj;

const noop = () => {};

type CellValue = string | number | boolean | null;

interface FrozenColumn {
  id: string;
  /** The SQL type the header shows; none for MongoDB. */
  type?: string;
  width: number;
  /** The MongoDB type token whose colour the cells take, as `sqlTypeColor` picks it. */
  token: string;
  numeric?: boolean;
  mono?: boolean;
}

const SQL_COLUMNS: FrozenColumn[] = [
  { id: 'code', type: 'text', width: 96, token: 'string' },
  { id: 'title', type: 'text', width: 220, token: 'string' },
  { id: 'state', type: 'ticket_state', width: 120, token: 'string' },
  { id: 'priority', type: 'int4', width: 84, token: 'int32', numeric: true },
  { id: 'urgent', type: 'bool', width: 80, token: 'boolean' },
  { id: 'due', type: 'date', width: 108, token: 'date', mono: true },
  { id: 'note', type: 'text', width: 200, token: 'string' }
];

const SQL_ROWS: Record<string, CellValue>[] = [
  [
    'T-1001',
    'Update the price list',
    'in_progress',
    2,
    false,
    '2026-11-02',
    'Ask finance for the sheet'
  ],
  ['T-1002', 'Answer the supplier', 'blocked', 3, true, '2026-11-03', null],
  ['T-1003', 'Plan the stock count', 'done', 4, false, null, 'Count on Monday'],
  ['T-1004', 'Check the refunds', 'open', 5, false, '2026-11-05', null],
  [
    'T-1005',
    'Write the release note for 2.0',
    'in_progress',
    1,
    true,
    '2026-11-06',
    'Draft in the wiki'
  ],
  ['T-1006', 'Fix the login page', 'blocked', 2, false, null, null],
  ['T-1007', 'Update the price list', 'done', 3, false, '2026-11-08', 'Done by Ada'],
  ['T-1008', 'Answer the supplier', 'open', 4, true, '2026-11-09', null]
].map((cells) => Object.fromEntries(SQL_COLUMNS.map((c, i) => [c.id, cells[i] ?? null])));

const MONGO_COLUMNS: FrozenColumn[] = [
  { id: '_id', width: 200, token: 'objectId', mono: true },
  { id: 'customer', width: 150, token: 'string' },
  { id: 'qty', width: 80, token: 'int32', numeric: true },
  { id: 'total', width: 100, token: 'decimal128', numeric: true },
  { id: 'status', width: 110, token: 'string' }
];

const MONGO_ROWS: Record<string, CellValue>[] = [
  ['6560a1f2c8e4b1a2d3f40001', 'Ada Lovelace', 3, '120.50', 'paid'],
  ['6560a1f2c8e4b1a2d3f40002', 'Alan Turing', 1, '18.00', 'pending'],
  ['6560a1f2c8e4b1a2d3f40003', 'Grace Hopper', 12, '402.10', 'shipped'],
  ['6560a1f2c8e4b1a2d3f40004', 'Edsger Dijkstra', 2, '64.00', 'paid'],
  ['6560a1f2c8e4b1a2d3f40005', 'Barbara Liskov', 5, '210.75', 'refunded']
].map((cells) => Object.fromEntries(MONGO_COLUMNS.map((c, i) => [c.id, cells[i] ?? null])));

function CellText({ value, column }: { value: CellValue; column: FrozenColumn }) {
  if (value === null) {
    return (
      <div
        className="tv-cell__content italic font-medium"
        style={{ color: 'var(--color-section-resultViewer-jsonNullColor)' }}
      >
        NULL
      </div>
    );
  }
  return (
    <div
      className={cn(
        'tv-cell__content',
        column.mono && 'font-mono text-xs',
        column.token === 'boolean' && 'font-medium'
      )}
      style={{ color: getMongoTypeColorCSS(column.token) }}
      title={String(value)}
    >
      {String(value)}
    </div>
  );
}

/** A row of the frozen grid, or the open JSON panel under row 2 (`withPanel`). */
const virtualItem = (index: number, start: number, size: number): VirtualItem => ({
  key: index,
  index,
  start,
  end: start + size,
  size,
  lane: 0
});

const PANEL_HEIGHT = 190;
/** The JSON value the open panel shows: row 2's `labels`. */
const LABELS = { team: 'shop', votes: 2, tags: ['vip', 'eu'] };

function FrozenGrid({
  columns,
  rows,
  withPanel = false
}: {
  columns: readonly FrozenColumn[];
  rows: readonly Record<string, CellValue>[];
  /** Row 2's `labels` is open under it, as a SQL JSON cell opens. */
  withPanel?: boolean;
}) {
  const headerRef = useRef<HTMLDivElement>(null);
  const headerCellRefs = useRef(new Map<string, HTMLDivElement>());
  const shadowRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const ids = columns.map((c) => c.id);
  const byId = new Map(columns.map((c) => [c.id, c]));
  const widths = new Map(columns.map((c) => [c.id, c.width]));
  const numeric = new Set(columns.filter((c) => c.numeric).map((c) => c.id));
  const totalRowWidth = INDEX_COL_WIDTH + columns.reduce((sum, c) => sum + c.width, 0);
  const items: VirtualItem[] = [];
  let start = 0;
  rows.forEach((_, index) => {
    items.push(virtualItem(index, start, ROW_HEIGHT));
    start += ROW_HEIGHT;
    if (withPanel && index === 1) {
      items.push(virtualItem(-1, start, PANEL_HEIGHT));
      start += PANEL_HEIGHT;
    }
  });
  return (
    <ResultGridShell
      onKeyDown={noop}
      selectionMode={false}
      bars={null}
      scrollShadowRef={shadowRef}
      scrollContainerRef={scrollRef}
      colCount={ids.length + 1}
      rowCount={rows.length + 1}
      totalRowWidth={totalRowWidth}
      header={
        <TableHeaderRow
          columns={ids}
          columnWidths={widths}
          numericColumns={numeric}
          pinnedColumns={new Set()}
          pinnedLeftOffsets={new Map()}
          lastPinnedColumn={null}
          sortState={null}
          handleSort={noop}
          idxWidth={INDEX_COL_WIDTH}
          isSmall={false}
          totalRowWidth={totalRowWidth}
          headerRef={headerRef}
          headerCellRefs={headerCellRefs}
          dragColumn={null}
          dropTarget={null}
          handleColDragStart={noop}
          handleResizeStart={noop}
          handleResizeDoubleClick={noop}
          headerMenu={{ open: noop }}
          toggleSearch={noop}
          showSearch={false}
          labelOf={(id) => {
            const type = byId.get(id)?.type;
            return type === undefined ? { label: id } : { label: id, suffix: type };
          }}
          renderExtras={() => null}
        />
      }
      totalSize={start}
      items={items}
      renderItem={(item) =>
        item.index === -1 ? (
          <ExpandedGridRow
            key="panel"
            item={item}
            rowIndex={1}
            viewportWidth={totalRowWidth}
            onResizeStart={noop}
          >
            {/* No `editingKey`: the layer's frame is the node's mark, and the row's outline
                under it would draw a second one. */}
            <NestedDataViewer value={LABELS} field="labels" />
          </ExpandedGridRow>
        ) : (
          <GridRowFrame key={item.key} item={item}>
            <GridRow
              columns={ids}
              rowIndex={item.index}
              displayIndex={item.index}
              rowLabel={item.index + 1}
              columnWidths={widths}
              numericColumns={numeric}
              pinnedLeftOffsets={new Map()}
              lastPinnedColumn={null}
              isSmall={false}
              renderCell={(id) => {
                const column = byId.get(id);
                return column ? (
                  <CellText value={rows[item.index]?.[id] ?? null} column={column} />
                ) : null;
              }}
            />
          </GridRowFrame>
        )
      }
      overlays={null}
    />
  );
}

/** MongoDB's tree of one order, `status` under edit. */
const ORDER = {
  _id: { $oid: '6560a1f2c8e4b1a2d3f40002' },
  customer: 'Alan Turing',
  qty: { $numberInt: '1' },
  total: { $numberDecimal: '18.00' },
  status: 'pending',
  createdAt: { $date: '2026-10-01T09:30:00Z' }
};

function treeRows(): FlatRow[] {
  const base = { documentIndex: 0, document: ORDER, highlighted: false, dimmed: false };
  const header: FlatRow = {
    ...base,
    id: 'doc0',
    kind: 'document-header',
    level: 0,
    keyName: 0,
    value: ORDER,
    path: 'doc[0]',
    expandable: true,
    expanded: true
  };
  const fields = Object.entries(ORDER).map(
    ([key, value]): FlatRow => ({
      ...base,
      id: `doc0.${key}`,
      kind: 'field',
      level: 1,
      keyName: key,
      value,
      path: key,
      expandable: false,
      expanded: false
    })
  );
  return [header, ...fields];
}

function FrozenTree() {
  injectStyles();
  return (
    <div role="treegrid" aria-label="Query results" className="h-full overflow-auto">
      {treeRows().map((row, index) => (
        <TreeRow
          key={row.id}
          row={row}
          rowIndex={index}
          isFocused={false}
          isCurrentMatch={false}
          keyColWidth={180}
          onToggle={noop}
          onClick={noop}
          onContextMenu={noop}
          isEditable={true}
          searchTerm=""
        />
      ))}
    </div>
  );
}

/** Where the anchor is: a selector inside the frame, and a box taken from it. */
interface AnchorSpec {
  selector: string;
  /** From the element's box to the anchor; the element's box when absent. */
  shape?: (box: LayerRect, element: Element) => LayerRect;
}

const cellOf = (column: string, row: number): AnchorSpec => ({
  selector: `[role="rowgroup"] [aria-rowindex="${row + 2}"] [data-column="${column}"]`
});

/**
 * A frame of fixed size that clips like the result panel, the frozen grid in it, and the layer's
 * host over it. The anchor is measured and the layer placed by `useAnchoredLayer`, the
 * hook the SQL grid uses, so a narrow window, a scroll and a resize move the layer as in the app.
 */
function Frame({
  width,
  height,
  grid,
  anchor,
  editor
}: {
  width: number;
  height: number;
  grid: ReactNode;
  anchor: AnchorSpec;
  editor: (anchor: LayerRect, place: LayerPlace) => ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  // Before the hook's own effects: they read the scroller.
  useLayoutEffect(() => {
    scrollerRef.current =
      hostRef.current?.parentElement?.querySelector<HTMLElement>(
        '[data-testid="table-scroll"], [role="treegrid"]'
      ) ?? null;
  }, []);
  const layer = useAnchoredLayer({
    hostRef,
    scrollerRef,
    findAnchor: () => hostRef.current?.parentElement?.querySelector(anchor.selector) ?? null,
    ...(anchor.shape ? { shape: anchor.shape } : {})
  });
  return (
    <div
      className="relative overflow-hidden rounded-lg border border-border bg-background"
      // A narrow window narrows the frame, as a dragged panel narrows the grid: the grid then
      // scrolls inside it, and the layer follows its cell.
      style={{ width, maxWidth: '100%', height }}
    >
      {grid}
      <div ref={hostRef} data-edit-layer className="absolute inset-0 z-20 pointer-events-none">
        {layer && editor(layer.anchor, layer.place)}
      </div>
    </div>
  );
}

const VALUE_NULL_DEFAULT: EditTypeOption[] = [
  { value: 'string', label: 'Value' },
  { value: 'null', label: 'NULL' },
  { value: 'default', label: 'DEFAULT' }
];
const VALUE_ONLY: EditTypeOption[] = [{ value: 'string', label: 'Value' }];
/** A JSON node's kinds, as `providerEditParts.tsx` names them. */
const NODE_TYPES: EditTypeOption[] = [
  { value: 'string', label: 'String' },
  { value: 'double', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'null', label: 'Null' },
  { value: 'json', label: 'JSON' }
];

interface EditorSpec {
  commit?: EditCommit;
  typeValue?: EditInputType;
  typeOptions?: readonly EditTypeOption[];
  error?: string;
  multiline?: boolean;
}

function Toolbar({ spec }: { spec: EditorSpec }) {
  return (
    <EditToolbar
      commit={spec.commit ?? 'Stage'}
      commitKey={spec.multiline ? 'Ctrl+Enter' : 'Enter'}
      {...(spec.typeValue === undefined ? {} : { typeValue: spec.typeValue })}
      {...(spec.typeOptions === undefined ? {} : { typeOptions: spec.typeOptions })}
      blocked={spec.error !== undefined}
      onCommit={noop}
      onCancel={noop}
    />
  );
}

/** The layer's props that every editor shares: the place, the refusal and the toolbar. */
function layerOf(anchor: LayerRect, place: LayerPlace, spec: EditorSpec) {
  return {
    anchor,
    ...place,
    error: spec.error,
    hint: editHint({
      commit: spec.commit ?? 'Stage',
      multiline: spec.multiline ?? false,
      typeChoice: (spec.typeOptions?.length ?? 0) > 1
    }),
    toolbar: <Toolbar spec={spec} />
  };
}

/** One line in the cell: the field `InCellEditor` draws, in the layer's frame. */
function TextEditor({
  anchor,
  place,
  spec,
  label,
  value,
  placeholder,
  numeric = false,
  mono = false
}: {
  anchor: LayerRect;
  place: LayerPlace;
  spec: EditorSpec;
  label: string;
  value: string;
  placeholder?: string;
  numeric?: boolean;
  /** A JSON node's text, as the panel draws it. */
  mono?: boolean;
}) {
  return (
    <AnchoredEditor
      {...layerOf(anchor, place, spec)}
      field={(ids) => (
        <CellFrame numeric={numeric} mono={mono} invalid={spec.error !== undefined}>
          <InCellEditor
            value={value}
            placeholder={placeholder}
            ariaLabel={label}
            describedBy={ids.describedBy}
            errorId={ids.errorId}
            invalid={spec.error !== undefined}
            align={numeric ? 'right' : 'left'}
            caret="end"
            onChange={noop}
            onCommit={noop}
            onCancel={noop}
            onGrow={noop}
          />
        </CellFrame>
      )}
    />
  );
}

/** The text box: at least 320 px, 4 rows to 10, over the next cells. */
const TEXT_BOX_WIDTH = 320;

function TextBoxEditor({
  anchor,
  place,
  spec,
  label,
  value,
  mono = false
}: {
  anchor: LayerRect;
  place: LayerPlace;
  spec: EditorSpec;
  label: string;
  value: string;
  mono?: boolean;
}) {
  const width = Math.min(
    Math.max(anchor.width, TEXT_BOX_WIDTH),
    place.maxWidth ?? Number.POSITIVE_INFINITY
  );
  return (
    <AnchoredEditor
      {...layerOf(anchor, place, { ...spec, multiline: true })}
      fieldWidth={width}
      fieldGrows
      field={(ids) => (
        <TextBoxField
          value={value}
          ariaLabel={label}
          describedBy={ids.describedBy}
          errorId={ids.errorId}
          invalid={spec.error !== undefined}
          mono={mono}
          onChange={noop}
        />
      )}
    />
  );
}

const STATES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'];

function EnumEditor({
  anchor,
  place,
  value
}: {
  anchor: LayerRect;
  place: LayerPlace;
  value: string;
}) {
  const spec: EditorSpec = { typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT };
  return (
    <AnchoredEditor
      {...layerOf(anchor, place, spec)}
      field={(ids) => (
        <CellFrame>
          <InCellEditor
            value={value}
            ariaLabel="Edit state · ticket_state"
            describedBy={ids.describedBy}
            caret="end"
            onChange={noop}
            onCommit={noop}
            onCancel={noop}
            onGrow={noop}
          />
        </CellFrame>
      )}
      drop={
        <EnumOptionList
          embedded
          items={STATES}
          value={value}
          highlightIndex={STATES.indexOf('done')}
          className="py-1"
          onPick={noop}
          onHighlight={noop}
        />
      }
    />
  );
}

/** The calendar's width: the date popover's (`DateInput`). */
const CALENDAR_WIDTH = 216;

function DateEditor({
  anchor,
  place,
  value
}: {
  anchor: LayerRect;
  place: LayerPlace;
  value: string;
}) {
  const calendar = useDateCalendar(value, SQL_DATE_TEXT, noop);
  const spec: EditorSpec = {
    typeValue: 'date',
    typeOptions: [
      { value: 'date', label: 'Value' },
      { value: 'null', label: 'NULL' }
    ]
  };
  return (
    <AnchoredEditor
      {...layerOf(anchor, place, spec)}
      field={(ids) => (
        <CellFrame mono>
          <InCellEditor
            value={value}
            ariaLabel="Edit due · date"
            describedBy={ids.describedBy}
            caret="end"
            onChange={noop}
            onCommit={noop}
            onCancel={noop}
            onGrow={noop}
          />
        </CellFrame>
      )}
      drop={
        <div style={{ width: CALENDAR_WIDTH }}>
          <DateCalendar calendar={calendar} />
        </div>
      }
    />
  );
}

function BooleanEditor({
  anchor,
  place,
  value
}: {
  anchor: LayerRect;
  place: LayerPlace;
  value: boolean;
}) {
  const spec: EditorSpec = {
    typeValue: 'boolean',
    typeOptions: [
      { value: 'boolean', label: 'Value' },
      { value: 'null', label: 'NULL' }
    ]
  };
  return (
    <AnchoredEditor
      {...layerOf(anchor, place, spec)}
      // The group's two segments need about 90 px; a narrower column lets the layer grow.
      fieldWidth={Math.max(anchor.width, 90)}
      field={() => <BooleanField value={value} ariaLabel="Edit urgent · bool" onChange={noop} />}
    />
  );
}

const SQL_GRID = <FrozenGrid columns={SQL_COLUMNS} rows={SQL_ROWS} />;
const MONGO_GRID = <FrozenGrid columns={MONGO_COLUMNS} rows={MONGO_ROWS} />;
/** The header row and eight rows, and room under them for the layer. */
const WIDE = 960;

/** 1. A NOT NULL column with no default: no type choice, only Cancel and Stage. */
export const PlainValue: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={SQL_GRID}
      anchor={cellOf('code', 2)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{}}
          label="Edit code · text"
          value="T-1003"
        />
      )}
    />
  )
};

/** 2. A nullable column with a default: the chip offers Value, NULL and DEFAULT. */
export const PlainValueWithType: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={SQL_GRID}
      anchor={cellOf('title', 2)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
          label="Edit title · text"
          value="Plan the stock count"
        />
      )}
    />
  )
};

/** 3. NULL chosen: the field is empty, with the keyword as its placeholder. */
export const NullChosen: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={SQL_GRID}
      anchor={cellOf('note', 2)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'null', typeOptions: VALUE_NULL_DEFAULT }}
          label="Edit note · text"
          value=""
          placeholder="NULL"
        />
      )}
    />
  )
};

const RELEASE_NOTE =
  'Write the release note for 2.0\n\n- The anchored editor\n- One edit surface in the cell\n- Long text grows into a box';

/** 4. Several lines: the text box grows out of the cell, 320 px wide, Ctrl+Enter stages. */
export const SeveralLines: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={SQL_GRID}
      anchor={cellOf('title', 4)}
      editor={(anchor, place) => (
        <TextBoxEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
          label="Edit title · text"
          value={RELEASE_NOTE}
        />
      )}
    />
  )
};

/** 5. A refusal at commit: the edit stays open, the reason under the field, Save is off. */
export const Refusal: Story = {
  render: () => (
    <Frame
      width={720}
      height={240}
      grid={MONGO_GRID}
      anchor={cellOf('qty', 1)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{
            commit: 'Save',
            typeValue: 'int32',
            typeOptions: MONGO_TYPE_OPTIONS,
            error: 'Int32 takes a whole number. Choose Double to keep 1.5.'
          }}
          label="Edit qty"
          value="1.5"
          numeric
        />
      )}
    />
  )
};

/** 6. An enum: the labels drop under the cell, the toolbar under the list. */
export const EnumList: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={330}
      grid={SQL_GRID}
      anchor={cellOf('state', 1)}
      editor={(anchor, place) => <EnumEditor anchor={anchor} place={place} value="blocked" />}
    />
  )
};

/** 7. A date: the calendar anchored under the cell, the toolbar under it. */
export const Calendar: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={420}
      grid={SQL_GRID}
      anchor={cellOf('due', 0)}
      editor={(anchor, place) => <DateEditor anchor={anchor} place={place} value="2026-11-02" />}
    />
  )
};

/** 8. A boolean: true and false as a segmented group in the cell. */
export const BooleanChoice: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={SQL_GRID}
      anchor={cellOf('urgent', 1)}
      editor={(anchor, place) => <BooleanEditor anchor={anchor} place={place} value={true} />}
    />
  )
};

/** 9. MongoDB: the chip lists the BSON types, the button is Save. */
export const MongoNumber: Story = {
  render: () => (
    <Frame
      width={720}
      height={220}
      grid={MONGO_GRID}
      anchor={cellOf('qty', 2)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ commit: 'Save', typeValue: 'int32', typeOptions: MONGO_TYPE_OPTIONS }}
          label="Edit qty"
          value="12"
          numeric
        />
      )}
    />
  )
};

/** The header (31 px) and eight rows, so the last row sits on the frame's bottom edge. */
const EXACT_HEIGHT = 31 + 8 * ROW_HEIGHT + 2;

/** 10. The last row: no room under it, so the layer flips above and mirrors its order. */
export const LastRowAbove: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={EXACT_HEIGHT}
      grid={SQL_GRID}
      anchor={cellOf('title', 7)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{
            typeValue: 'string',
            typeOptions: VALUE_NULL_DEFAULT,
            error: 'The draft holds 1 MiB at most. This text is 1.2 MiB.'
          }}
          label="Edit title · text"
          value="Answer the supplier"
        />
      )}
    />
  )
};

/** The four columns that end at the frame's right edge. */
const EDGE_COLUMNS = SQL_COLUMNS.filter((c) => ['code', 'title', 'state', 'note'].includes(c.id));
const EDGE_WIDTH = INDEX_COL_WIDTH + EDGE_COLUMNS.reduce((sum, c) => sum + c.width, 0) + 2;

/** 11. The right edge: the text box would pass the clip, so it aligns to the cell's right edge. */
export const RightEdge: Story = {
  render: () => (
    <Frame
      width={EDGE_WIDTH}
      height={300}
      grid={<FrozenGrid columns={EDGE_COLUMNS} rows={SQL_ROWS} />}
      anchor={cellOf('note', 1)}
      editor={(anchor, place) => (
        <TextBoxEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'string', typeOptions: VALUE_ONLY }}
          label="Edit note · text"
          value={'Call them on Tuesday.\nThey want the new price list first.'}
        />
      )}
    />
  )
};

const NARROW_COLUMNS = SQL_COLUMNS.map((c) => (c.id === 'priority' ? { ...c, width: 60 } : c));

/** 12. A 60 px column: the field stays in the cell, the toolbar keeps its own width. */
export const NarrowColumn: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={300}
      grid={<FrozenGrid columns={NARROW_COLUMNS} rows={SQL_ROWS} />}
      anchor={cellOf('priority', 2)}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
          label="Edit priority · int4"
          value="4"
          numeric
        />
      )}
    />
  )
};

const JSON_COLUMNS: FrozenColumn[] = [
  ...SQL_COLUMNS.slice(0, 3),
  { id: 'labels', type: 'jsonb', width: 240, token: 'object', mono: true }
];
const JSON_ROWS = SQL_ROWS.map((row, i) => ({
  ...row,
  labels: i === 1 ? '{ team: "shop", votes: 2, tags: [...] }' : null
}));

/** The node row's value, to the row's right end: the key stays in view. */
const nodeValueOf = (path: string): AnchorSpec => ({
  selector: `[data-node-path="${path}"]`,
  shape: (box, element) => {
    const value = element.querySelector('button > span:last-child');
    if (!value) return box;
    const hostLeft = element.getBoundingClientRect().left - box.left;
    const left = value.getBoundingClientRect().left - hostLeft - 4;
    return { left, top: box.top, width: 200, height: box.height };
  }
});

/** 13. A JSON node in the open panel: the layer on the node row, with JSON's kinds. */
export const JsonNode: Story = {
  render: () => (
    <Frame
      width={WIDE}
      height={480}
      grid={<FrozenGrid columns={JSON_COLUMNS} rows={JSON_ROWS} withPanel />}
      anchor={nodeValueOf('labels.votes')}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'double', typeOptions: NODE_TYPES }}
          label="Edit labels · jsonb, votes"
          value="2"
          mono
        />
      )}
    />
  )
};

/** 13b. A MongoDB tree node: the layer on the value column, Save, the BSON types. */
export const MongoTreeNode: Story = {
  render: () => (
    <Frame
      width={720}
      height={260}
      grid={<FrozenTree />}
      anchor={{
        selector: '[data-path="status"] > div:nth-child(2)'
      }}
      editor={(anchor, place) => (
        <TextEditor
          anchor={anchor}
          place={place}
          spec={{ commit: 'Save', typeValue: 'string', typeOptions: MONGO_TYPE_OPTIONS }}
          label="Edit status"
          value="pending"
        />
      )}
    />
  )
};

/** The narrowest panel `layout:check` drags to. */
const NARROW_PANEL = 280;

/** 14. A 280 px panel: the text box drops its 320 px floor to the clip less 16 px. */
export const NarrowPanel: Story = {
  render: () => (
    <Frame
      width={NARROW_PANEL}
      height={300}
      grid={SQL_GRID}
      // The box passes the clip, so it clamps 8 px inside it and drops its 320 px floor to the
      // clip less 16 px.
      anchor={cellOf('title', 1)}
      editor={(anchor, place) => (
        <TextBoxEditor
          anchor={anchor}
          place={place}
          spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
          label="Edit title · text"
          value={'Answer the supplier\nand ask for the new terms'}
        />
      )}
    />
  )
};

/*
 * One theme a picture. A theme cannot be put on a subtree: `main.css` derives tokens such as the
 * tertiary background from the root's variables, so a box that sets a light theme's variables
 * still inherits the dark derivations and draws dark bands and a dark panel. So the sheet is shot
 * twice, `bun run shot` with and without `--theme monghoul-light`.
 */
const SHEET_WIDTH = 1000;

function SheetColumn() {
  return (
    <>
      <Frame
        width={SHEET_WIDTH}
        height={150}
        grid={SQL_GRID}
        anchor={cellOf('title', 1)}
        editor={(anchor, place) => (
          <TextEditor
            anchor={anchor}
            place={place}
            spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
            label="Edit title · text"
            value="Answer the supplier"
          />
        )}
      />
      <Frame
        width={SHEET_WIDTH}
        height={220}
        grid={SQL_GRID}
        anchor={cellOf('title', 1)}
        editor={(anchor, place) => (
          <TextBoxEditor
            anchor={anchor}
            place={place}
            spec={{ typeValue: 'string', typeOptions: VALUE_NULL_DEFAULT }}
            label="Edit title · text"
            value={RELEASE_NOTE}
          />
        )}
      />
      <Frame
        width={SHEET_WIDTH}
        height={170}
        grid={MONGO_GRID}
        anchor={cellOf('qty', 1)}
        editor={(anchor, place) => (
          <TextEditor
            anchor={anchor}
            place={place}
            spec={{
              commit: 'Save',
              typeValue: 'int32',
              typeOptions: MONGO_TYPE_OPTIONS,
              error: 'Int32 takes a whole number. Choose Double to keep 1.5.'
            }}
            label="Edit qty"
            value="1.5"
            numeric
          />
        )}
      />
      <Frame
        width={SHEET_WIDTH}
        height={290}
        grid={SQL_GRID}
        anchor={cellOf('state', 1)}
        editor={(anchor, place) => <EnumEditor anchor={anchor} place={place} value="blocked" />}
      />
      <Frame
        width={SHEET_WIDTH}
        height={150}
        grid={SQL_GRID}
        anchor={cellOf('urgent', 1)}
        editor={(anchor, place) => <BooleanEditor anchor={anchor} place={place} value={true} />}
      />
      <Frame
        width={SHEET_WIDTH}
        height={400}
        grid={SQL_GRID}
        anchor={cellOf('due', 0)}
        editor={(anchor, place) => <DateEditor anchor={anchor} place={place} value="2026-11-02" />}
      />
    </>
  );
}

/** The main states in one picture: shoot it in Monghoul Dark and in Monghoul Light. */
export const Sheet: Story = {
  parameters: { layout: 'fullscreen' },
  render: () => (
    <div className="flex flex-col gap-3 p-3">
      <SheetColumn />
    </div>
  )
};
