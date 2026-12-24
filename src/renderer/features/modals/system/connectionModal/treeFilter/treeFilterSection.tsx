/**
 * The connection form's tree select: which databases, collections, schemas and tables the
 * connection tree shows. MongoDB's, PostgreSQL's and ClickHouse's forms draw this one section
 * so the three engines have one control and one wording.
 *
 * It is the app's `Tree`: one tab stop, the arrows move, Right and Left open and close, Space
 * toggles a row's checkbox, Enter opens a row, and Shift+F10 opens a row's menu. Each row says
 * "shown" or "hidden" to a screen reader and carries `aria-checked`. The box has its own scroll,
 * so a long list does not make the form taller.
 */
import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import { Menu, type MenuItem } from '@renderer/components/menu';
import { Tree, type TreeNode } from '@renderer/components/tree';
import type { TreeFilterRow } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import { treeFilterPathKey } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import { Button } from '@renderer/primitives/form/button';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { Select } from '@renderer/primitives/form/select';
import { ruleAt } from '@shared/tree/treeChildFilters';
import { memo, useMemo, useState } from 'react';
import { MdMoreHoriz } from 'react-icons/md';
import type { TreeFilterModel } from './treeFilter.bridge';
import {
  AddNameField,
  type EveryDatabaseLink,
  everyDatabaseWords,
  RowEnd,
  RowLabel
} from './treeFilterRow';

interface MenuState {
  position: { x: number; y: number };
  path: string[];
  row?: TreeFilterRow;
}

/** "New databases show" or "New databases stay hidden": the two modes, by what a new one does. */
function modeLabel(noun: string, mode: 'ignore' | 'allow'): string {
  return mode === 'ignore' ? `New ${noun} show` : `New ${noun} stay hidden`;
}

export const TreeFilterSection = memo(function TreeFilterSection({
  model,
  everyDatabase
}: {
  model: TreeFilterModel;
  /** MongoDB's every-database rule: the reason link on a row it hides opens its section. */
  everyDatabase?: EveryDatabaseLink | undefined;
}) {
  const { editor, rows, search, limitError, addingAt, rootMode, rootSuggestions } = model;
  const nouns = editor.engine.nouns;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [rootInput, setRootInput] = useState('');

  const byId = useMemo(() => {
    const map = new Map<string, TreeFilterRow>();
    const walk = (list: readonly TreeFilterRow[]) => {
      for (const row of list) {
        map.set(row.id, row);
        if (row.children) walk(row.children);
      }
    };
    walk(rows);
    return map;
  }, [rows]);

  const nodes = useMemo(() => {
    const toNode = (row: TreeFilterRow): TreeNode => {
      const childPath = [...row.path, row.name];
      const adding =
        row.container &&
        addingAt !== null &&
        treeFilterPathKey(addingAt) === treeFilterPathKey(childPath);
      const children = row.children?.map(toNode);
      return {
        id: row.id,
        label: (
          <RowLabel
            row={row}
            noun={nouns[row.path.length + 1] ?? 'objects'}
            everyDatabase={everyDatabase}
          />
        ),
        suffix: (
          <RowEnd
            row={row}
            onMenu={(position) => setMenu({ position, path: childPath, row })}
            onRemove={() => editor.remove(row.path, row.name)}
            onNote={() =>
              row.note?.action === 'more' ? editor.more(row.path) : editor.retry(row.path)
            }
          />
        ),
        ...(row.note ? {} : { checked: row.checked }),
        ...(row.container ? { expandable: true } : {}),
        ...(children || adding
          ? {
              children: [
                ...(adding
                  ? [
                      {
                        id: `tf-add:${treeFilterPathKey(childPath)}`,
                        label: (
                          <AddNameField
                            noun={nouns[childPath.length] ?? 'objects'}
                            onAdd={(name) => editor.add(childPath, name)}
                            onClose={() => editor.addingAt.set(null)}
                          />
                        )
                      }
                    ]
                  : []),
                ...(children ?? [])
              ]
            }
          : {}),
        stickyLevel: null
      };
    };
    return rows.map(toNode);
  }, [rows, nouns, addingAt, editor, everyDatabase]);

  const expandedIds = useMemo(
    () =>
      [...byId.values()]
        .filter((row) => row.container && editor.isOpen([...row.path, row.name]))
        .map((row) => row.id),
    [byId, editor]
  );

  /** A row's checkbox, or a note's action. */
  const activate = (id: string) => {
    const row = byId.get(id);
    if (!row) return;
    if (row.note) {
      if (row.note.action === 'more') editor.more(row.path);
      else if (row.note.action === 'retry') editor.retry(row.path);
      return;
    }
    if (!row.everyDatabase && !row.locked) editor.toggle(row.path, row.name);
  };
  const openMenuAt = (id: string, position: { x: number; y: number }) => {
    const row = byId.get(id);
    if (row && !row.note) setMenu({ position, path: [...row.path, row.name], row });
  };

  const menuItems = menu ? itemsOf(menu, model, nouns, everyDatabase, () => setMenu(null)) : [];

  return (
    // No heading of its own: the form's "What the Tree Shows" names it.
    <div className="space-y-2" data-testid="tree-filter">
      <p className="text-xs text-foreground-tertiary">
        Clear a checkbox to hide the row in the connection tree. A query still reaches a hidden
        object.
      </p>
      {/* The mode takes a line of its own when the form is narrow (`layout:check`, 280px). */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <SearchInput
          aria-label="Find a name"
          placeholder="Find a name"
          value={search}
          onChange={(e) => editor.search.set(e.target.value)}
          onClear={() => editor.search.set('')}
          wrapperClassName="flex-1 min-w-[10rem]"
          data-testid="tree-filter-search"
        />
        <Select
          aria-label={`What new ${nouns[0]} do`}
          selectSize="sm"
          value={rootMode}
          onChange={(value) => editor.setMode([], value as 'ignore' | 'allow')}
          options={[
            { value: 'ignore', label: modeLabel(nouns[0] ?? 'databases', 'ignore') },
            { value: 'allow', label: modeLabel(nouns[0] ?? 'databases', 'allow') }
          ]}
          className="w-56 max-w-full"
          data-testid="tree-filter-mode"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`More for the ${nouns[0]}`}
          title={`Show or hide all ${nouns[0]}`}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setMenu({ position: { x: box.left, y: box.bottom }, path: [] });
          }}
          data-testid="tree-filter-root-menu"
        >
          <MdMoreHoriz size={16} aria-hidden="true" />
        </Button>
      </div>
      <div
        className="max-h-64 overflow-y-auto rounded-md border border-[var(--color-border)] py-1"
        data-testid="tree-filter-tree"
      >
        <Tree
          nodes={nodes}
          expandedIds={expandedIds}
          onExpandedChange={(ids) => {
            const now = new Set(ids);
            const before = new Set(expandedIds);
            for (const id of [...now, ...before]) {
              if (now.has(id) === before.has(id)) continue;
              const row = byId.get(id);
              if (row) editor.toggleOpen([...row.path, row.name]);
            }
          }}
          onClick={(_e, id) => activate(id)}
          // Space reaches this as a key; a mouse double click already toggled twice.
          onDoubleClick={(e, id) => {
            if (e.type === 'keydown') activate(id);
          }}
          onActivate={(id) => {
            const row = byId.get(id);
            if (row?.container) editor.toggleOpen([...row.path, row.name]);
            else activate(id);
          }}
          onContextMenu={(e, id) => openMenuAt(id, { x: e.clientX, y: e.clientY })}
          onMenuKey={(id, anchor) => openMenuAt(id, anchor)}
          styleOptions={{ indentSize: 16, minHeight: 26 }}
        />
      </div>
      <AutocompleteInput
        ariaLabel={`Add a ${nouns[0]?.replace(/s$/, '') ?? 'database'} by name`}
        value={rootInput}
        onChange={setRootInput}
        onSelect={(value) => {
          if (editor.add([], value)) setRootInput('');
        }}
        // Enter on a typed name adds it: a rule can name a database the server does not list.
        // The list's own Enter, on an option the keys moved to, picks that option first.
        onKeyDown={(e) => {
          if (e.key === 'Enter' && editor.add([], rootInput)) setRootInput('');
        }}
        options={rootSuggestions}
        placeholder={`Add a ${nouns[0]?.replace(/s$/, '') ?? 'database'} by name`}
        inputSize="sm"
        data-testid="tree-filter-add"
      />
      {limitError && (
        <p role="alert" className="text-xs text-error" data-testid="tree-filter-limit">
          {limitError}
        </p>
      )}
      <Menu
        open={menu !== null}
        position={menu?.position ?? null}
        onClose={() => setMenu(null)}
        items={menuItems}
        portal
        focusOnOpen
      />
    </div>
  );
});

/** The menu of a container, of a name the server does not list, or of the connection's rule. */
function itemsOf(
  menu: MenuState,
  model: TreeFilterModel,
  nouns: readonly string[],
  everyDatabase: EveryDatabaseLink | undefined,
  close: () => void
): MenuItem[] {
  const { editor } = model;
  const { path, row } = menu;
  const run = (action: () => void) => () => {
    action();
    close();
  };
  if (row?.stale) {
    return [
      {
        id: 'remove',
        label: 'Remove from the Filter',
        onClick: run(() => editor.remove(row.path, row.name))
      }
    ];
  }
  if (row && !row.container) {
    return [
      {
        id: 'toggle',
        label: row.checked ? 'Hide' : 'Show Again',
        disabled: row.everyDatabase || !!row.locked,
        ...(row.locked ? { disabledReason: row.locked } : {}),
        ...(row.everyDatabase
          ? { disabledReason: `${everyDatabaseWords(everyDatabase?.mode ?? 'ignore').reason}.` }
          : {}),
        onClick: run(() => editor.toggle(row.path, row.name))
      }
    ];
  }
  const noun = nouns[path.length] ?? 'objects';
  const mode = ruleAt(editor.filterNow(), path).mode;
  return [
    {
      id: 'mode-ignore',
      label: modeLabel(noun, 'ignore'),
      checked: mode === 'ignore',
      radio: true,
      onClick: run(() => editor.setMode(path, 'ignore'))
    },
    {
      id: 'mode-allow',
      label: modeLabel(noun, 'allow'),
      checked: mode === 'allow',
      radio: true,
      onClick: run(() => editor.setMode(path, 'allow'))
    },
    { id: 'sep-1', label: '', separator: true },
    { id: 'show-all', label: 'Show All', onClick: run(() => editor.showAll(path)) },
    { id: 'hide-all', label: 'Hide All', onClick: run(() => editor.hideAll(path)) },
    ...(path.length > 0
      ? [
          { id: 'sep-2', label: '', separator: true },
          {
            id: 'add',
            label: 'Add a Name…',
            onClick: run(() => {
              if (!editor.isOpen(path)) editor.toggleOpen(path);
              editor.addingAt.set(path);
            })
          }
        ]
      : [])
  ];
}
