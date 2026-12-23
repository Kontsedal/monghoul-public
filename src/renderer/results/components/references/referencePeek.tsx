/**
 * The peeks a reference link opens, over the page (`resultViewer.references.ts` holds them). A
 * stack: a reference inside a peek opens the next peek beside it, so a chain reads left to right; a
 * link in peek N replaces everything above N; Escape closes the top one, and a click outside closes
 * all. The text is selectable (`select-text`, since `base.css` turns selection off on the body). A
 * collection's name sits in the header and tooltips, never on a button.
 */
import { useValue } from '@kontsedal/olas-react';
import { Button } from '@renderer/primitives/form/button';
import type {
  PeekAnchor,
  ReferenceLinksApi,
  ReferencePeek
} from '@renderer/results/resultViewer.references';
import {
  findReferencesTitle,
  isUnconfirmed,
  singularOf
} from '@renderer/results/resultViewer.references';
import { getRawValue } from '@renderer/results/values/extendedJSONValues';
import { IS_MAC } from '@renderer/utils/platform';
import { endColumns, type RelationshipHint } from '@shared/databaseMap/databaseMap';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  MdClose,
  MdContentCopy,
  MdErrorOutline,
  MdNorthEast,
  MdOpenInNew,
  MdSearch
} from 'react-icons/md';
import { PeekTree } from './peekTree';
import { type ReferenceLinks, ReferenceLinksContext } from './referenceLinks';

const PEEK_WIDTH = 380;
const GAP = 8;
const DEEPER_ROOM = 420;

/**
 * Where a peek goes, never wider or taller than the window: it scrolls inside rather than off the
 * edge. The first one opens under its link, or over it when there is more room above. A deeper
 * one opens beside the peek its link sits in, level with that peek's top, so a chain reads as a
 * row: to the right when it fits, else to the left, else against the window's right edge. It
 * moves up when that leaves it less than `DEEPER_ROOM` of height.
 */
function placement(anchor: PeekAnchor) {
  const width = Math.min(PEEK_WIDTH, window.innerWidth - 2 * GAP);
  if (anchor.beside) {
    const right = anchor.beside.right + GAP;
    const left = anchor.beside.left - GAP - width;
    const x =
      right + width <= window.innerWidth - GAP
        ? right
        : left >= GAP
          ? left
          : Math.max(GAP, window.innerWidth - width - GAP);
    const top = Math.max(GAP, Math.min(anchor.beside.top, window.innerHeight - GAP - DEEPER_ROOM));
    return { left: x, width, top, maxHeight: window.innerHeight - top - GAP };
  }
  const left = Math.max(GAP, Math.min(anchor.left, window.innerWidth - width - GAP));
  const spaceBelow = window.innerHeight - anchor.bottom - 14;
  const spaceAbove = anchor.top - 14;
  const below = spaceBelow >= 300 || spaceBelow >= spaceAbove;
  return below
    ? { left, width, top: anchor.bottom + 6, maxHeight: Math.max(160, spaceBelow) }
    : {
        left,
        width,
        bottom: window.innerHeight - anchor.top + 6,
        maxHeight: Math.max(160, spaceAbove)
      };
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-2 py-1" aria-hidden="true">
      {[72, 88, 60, 80].map((width) => (
        <div key={width} className="flex gap-3">
          <div className="h-3 w-16 rounded bg-hover motion-safe:animate-pulse" />
          <div
            className="h-3 rounded bg-hover motion-safe:animate-pulse"
            style={{ width: `${width}%` }}
          />
        </div>
      ))}
    </div>
  );
}

function Peek({
  peek,
  level,
  links,
  references,
  onOpenDeeper
}: {
  peek: ReferencePeek;
  level: number;
  links: ReferenceLinksApi;
  /** The peeked collection's own references, which link to the next peek. */
  references: ReadonlyMap<string, RelationshipHint> | undefined;
  /** A link in this peek opened the next one: `trigger` gets the focus back when that closes. */
  onOpenDeeper: (trigger: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const token = peek.token;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `token` is the TRIGGER. A new read at this level is a new peek, and its first action takes the focus again; without it, a peek replaced in place would leave the focus on a link that is gone.
  useEffect(() => {
    // Into the peek, so Tab reaches its buttons: it is drawn at the end of the document.
    ref.current?.querySelector<HTMLButtonElement>('[data-peek-actions] button')?.focus();
  }, [token]);

  // The links inside this peek are the peeked collection's, and each opens the next peek beside
  // this one. Null when that collection references nothing, so no link shows in the tree.
  const deeper = useMemo<ReferenceLinks | null>(
    () =>
      references && references.size > 0
        ? {
            targets: new Map([...references].map(([path, hint]) => [path, hint.target.collection])),
            unconfirmed: unconfirmedPaths(references),
            follow: (path, value, anchor, open, trigger) => {
              const box = ref.current?.getBoundingClientRect();
              if (!open) onOpenDeeper(trigger ?? null);
              links.followInPeek(
                level,
                path,
                value,
                box
                  ? { ...anchor, beside: { left: box.left, right: box.right, top: box.top } }
                  : anchor,
                open
              );
            },
            // A SQL key is read from the peeked row's text (`followInPeek`), so a JSON column
            // that opens as a tree links too.
            ...(links.noun === 'row'
              ? { followable: (v: unknown) => v !== null && v !== undefined }
              : {})
          }
        : null,
    [references, links, level, onOpenDeeper]
  );

  const style = placement(peek.anchor);
  const { source, target } = peek.hint;
  const singular = singularOf(target.collection);
  // A SQL key names every column and holds a text for each.
  const by = endColumns(target).join(', ');
  const valueText = Array.isArray(peek.value)
    ? peek.value.join(', ')
    : getRawValue(peek.value as never);
  const noun = links.noun;

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`Referenced ${singular}`}
      className="reference-peek fixed z-50 flex flex-col bg-background-tertiary border border-border rounded-lg shadow-lg overflow-hidden"
      style={style}
      data-testid="reference-peek"
      data-peek-level={level}
    >
      {/* One 32px line: what was found, and by which field.
          The value is the body's own `_id` row, and the whole reference is in the tooltip. */}
      <div
        className="shrink-0 flex items-center gap-1.5 h-8 pl-3 pr-1.5 border-b border-border min-w-0 select-text"
        title={`${source.collection}.${endColumns(source).join(', ')} → ${target.collection}.${by} = ${valueText}`}
      >
        <MdNorthEast size={12} className="shrink-0 text-primary" aria-hidden="true" />
        <span className="font-mono text-11 font-semibold truncate min-w-0">
          {target.collection}
        </span>
        <span className="font-mono text-10 text-foreground-tertiary truncate min-w-0">by {by}</span>
        <button
          type="button"
          className="ml-auto shrink-0 h-6 w-6 inline-flex items-center justify-center rounded-md text-foreground-tertiary hover:bg-hover hover:text-foreground"
          aria-label="Close"
          title="Close (Escape)"
          onClick={() => links.closePeek(level)}
        >
          <MdClose size={13} />
        </button>
      </div>

      {/* A sole Likely reference links before a person confirms it. One
          quiet line says so, with the map inspector's two verdicts. After Confirm it goes away and
          the peek stays; after Not a reference the peek closes. No button names a collection. */}
      {isUnconfirmed(peek.hint) && (
        <div
          className="shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 border-b border-border bg-background-secondary"
          data-testid="peek-unconfirmed"
        >
          <span className="flex-1 min-w-0 text-11 text-foreground-secondary select-text">
            Likely reference. Not confirmed.
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => void links.confirmPeeked(level)}>
              Confirm
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void links.dismissPeeked(level)}
              title="Dismiss this reference in the Database Map"
            >
              Not a reference
            </Button>
          </span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 flex flex-col">
        {peek.status === 'loading' && <Skeleton />}
        {peek.status === 'found' && (
          <ReferenceLinksContext.Provider value={deeper}>
            <PeekTree
              key={token}
              document={peek.tree ?? peek.document}
              row={links.noun === 'row' ? peek.document : undefined}
            />
          </ReferenceLinksContext.Provider>
        )}
        {peek.status === 'missing' && (
          <p className="m-0 px-1 text-xs text-foreground-secondary leading-snug select-text">
            No {singular} has this {by}. It may have been deleted, or the reference may point at{' '}
            {noun === 'row' ? 'rows' : 'documents'} that are gone.
          </p>
        )}
        {peek.status === 'error' && (
          <div className="flex items-start gap-2 px-1">
            <MdErrorOutline size={14} className="shrink-0 mt-0.5 text-error" aria-hidden="true" />
            <p className="m-0 flex-1 text-xs text-foreground-secondary leading-snug break-words select-text">
              {peek.message}
            </p>
            <Button variant="secondary" size="xs" onClick={() => links.retryPeek(level)}>
              Retry
            </Button>
          </div>
        )}
      </div>

      <div
        data-peek-actions
        className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-t border-border bg-background-secondary"
      >
        <Button
          variant="secondary"
          size="xs"
          onClick={() => links.openPeeked(level)}
          title={`Open this ${singular} in a new query tab`}
        >
          <MdOpenInNew size={13} />
          <span>Open {noun}</span>
        </Button>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => links.filterPeekedSource(level)}
          title={findReferencesTitle(peek.hint)}
        >
          <MdSearch size={13} />
          <span>Find references</span>
        </Button>
        {peek.status === 'found' && (
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto"
            onClick={() => links.copyPeeked(level)}
            aria-label={`Copy the ${noun}`}
            title={`Copy the ${noun} as JSON`}
          >
            <MdContentCopy size={13} />
          </Button>
        )}
        {peek.status === 'found' && (
          <span className="w-full text-10 text-foreground-tertiary">
            {peek.ms} ms · {IS_MAC ? 'Cmd' : 'Ctrl'}+click a link to open it at once
          </span>
        )}
      </div>
    </div>,
    document.body
  );
}

/**
 * Puts the result's links in context for the views inside, and draws the open peeks.
 *
 * One set of window listeners serves the whole stack: Escape closes the top peek, and a mouse
 * press outside every peek or a resize closes them all, because each peek is placed against the
 * window it opened in. The focus goes back to the link that opened the peek that closed, when that
 * link is still on screen, but not after a click outside: that click put the focus where it wanted.
 */
export function ReferenceLinksProvider({
  links,
  children
}: {
  links: ReferenceLinksApi;
  children: ReactNode;
}) {
  const references = useValue(links.references);
  const likely = useValue(links.likely);
  const canAdd = useValue(links.canAddRelationship);
  const byCollection = useValue(links.referencesByCollection);
  const peeks = useValue(links.peeks);
  /** `triggers[n]` is the link that opened peek n. */
  const triggers = useRef<(HTMLElement | null)[]>([]);
  // Not null on a database with no links at all, when the result names its collection: that is
  // where Add Relationship is the way to make the first one.
  const value = useMemo<ReferenceLinks | null>(
    () =>
      references.size === 0 && likely.size === 0 && !canAdd
        ? null
        : {
            targets: new Map([...references].map(([path, hint]) => [path, hint.target.collection])),
            unconfirmed: unconfirmedPaths(references),
            follow: (path, v, anchor, open, from) => {
              if (!open) triggers.current = [from ?? null];
              links.followReference(path, v, anchor, open);
            },
            likely: new Map([...likely].map(([path, hint]) => [path, hint.target.collection])),
            confirm: (path) => void links.confirmReference(path),
            dismiss: (path) => void links.dismissReference(path),
            ...(canAdd ? { add: (path: string) => void links.addRelationship(path) } : {}),
            ...(links.noun === 'row'
              ? { followable: isSqlKeyValue, mayAdd: links.mayAddSql, noun: 'row' as const }
              : {})
          },
    [references, likely, canAdd, links]
  );
  const openers = useMemo(
    () =>
      Array.from({ length: peeks.length }, (_, level) => (trigger: HTMLElement | null) => {
        triggers.current = [...triggers.current.slice(0, level + 1), trigger];
      }),
    [peeks.length]
  );

  const count = peeks.length;
  const shown = useRef(count);
  useEffect(() => {
    const before = shown.current;
    shown.current = count;
    if (count >= before) return;
    const from = triggers.current[count];
    triggers.current = triggers.current.slice(0, count);
    if (from?.isConnected) from.focus();
  }, [count]);

  useEffect(() => {
    if (count === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') links.closeTopPeek();
    };
    const onDown = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-testid="reference-peek"]')) return;
      triggers.current = [];
      links.closePeek();
    };
    const onResize = () => links.closePeek();
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
    };
  }, [links, count]);

  return (
    <ReferenceLinksContext.Provider value={value}>
      {children}
      {peeks.map((peek, level) => (
        <Peek
          // A peek is its level in the stack. A new read at a level replaces that peek in place,
          // and `token` resets what it holds.
          key={level}
          peek={peek}
          level={level}
          links={links}
          references={byCollection.get(peek.hint.target.collection)}
          onOpenDeeper={openers[level] ?? noop}
        />
      ))}
    </ReferenceLinksContext.Provider>
  );
}

const noop = () => {};

/** The paths whose link is unconfirmed: a sole Likely reference that no person confirmed. */
function unconfirmedPaths(references: ReadonlyMap<string, RelationshipHint>): ReadonlySet<string> {
  return new Set([...references].filter(([, hint]) => isUnconfirmed(hint)).map(([path]) => path));
}

/** A SQL link's value: the text of a key column, or of each column of a composite key. */
function isSqlKeyValue(value: unknown): boolean {
  if (typeof value === 'string') return true;
  return (
    Array.isArray(value) && value.length > 0 && value.every((text) => typeof text === 'string')
  );
}
