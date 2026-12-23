/**
 * What the Database Map tab draws and where it looks: the view switch, the selection, the
 * narrowed neighbourhood, the camera and the boxes and layout of the shown relationships. The
 * controller (`databaseMap.controller.ts`) makes one; the drawing rules are the pure `mapModel.ts`.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { DatabaseMapFocus } from '@renderer/platform/events';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import type {
  DatabaseMapView,
  LocateRequest,
  MapSelection,
  MapViewport
} from '../databaseMap.types';
import {
  buildBoxes,
  buildRail,
  type FieldsMode,
  neighbourhood,
  type ShowFilter,
  shownTier,
  visibleRelationships
} from '../mapModel';
import { boxHeight } from './mapGeometry';
import type { layoutMap, MapLayout } from './mapLayout';

const NO_EXPANDED: ReadonlySet<string> = new Set();

export function createMapCanvas(ctx: Ctx, args: { map: ReadSignal<DatabaseMap | undefined> }) {
  const { map } = args;
  const view = signal<DatabaseMapView>('map');
  const fieldsMode = signal<FieldsMode>('all');
  const show = signal<ShowFilter>('default');
  const selection = signal<MapSelection>(null);
  const expanded = signal<ReadonlySet<string>>(NO_EXPANDED);
  /**
   * The camera, as the user last left it. `null` until they pan or zoom, and while it is null the
   * canvas fits the map each time the map grows, so a first scan is watched whole. Kept here and
   * not in the canvas, because switching to Collections and back unmounts the canvas.
   */
  const viewport = signal<MapViewport | null>(null);
  /** The collection the canvas is asked to bring into view, numbered so a repeat still moves. */
  const locate = signal<LocateRequest | null>(null);
  let locateSeq = 0;
  /**
   * The one collection whose neighbourhood the map is narrowed to, or null for the whole map.
   * Only an explicit action sets it. A click selects and never narrows: narrowing on a click
   * re-laid out the whole canvas under the pointer.
   */
  const focus = signal<string | null>(null);
  const hops = signal<1 | 2>(1);
  const railFilter = signal('');

  const shown = computed(() => visibleRelationships(map.value?.relationships ?? [], show.value));
  const dismissedCount = computed(
    () => (map.value?.relationships ?? []).filter((r) => shownTier(r) === 'dismissed').length
  );
  const possibleCount = computed(
    () => (map.value?.relationships ?? []).filter((r) => shownTier(r) === 'possible').length
  );
  const selectedCollectionName = computed(() => {
    const s = selection.value;
    if (s?.kind === 'collection') return s.name;
    if (s?.kind === 'relationship') {
      return map.value?.relationships.find((r) => r.id === s.id)?.source.collection ?? null;
    }
    return null;
  });
  const only = computed(() => {
    const name = focus.value;
    return name ? neighbourhood(shown.value, name, hops.value) : undefined;
  });
  const boxes = computed(() => {
    const m = map.value;
    if (!m) return [];
    return buildBoxes(m, shown.value, fieldsMode.value, expanded.value, only.value);
  });

  const layoutModule = signal<{ layoutMap: typeof layoutMap } | null>(null);
  let layoutRequested = false;
  ctx.effect(() => {
    if (layoutRequested || boxes.value.length === 0) return;
    layoutRequested = true;
    void import('./mapLayout').then((module) => layoutModule.set(module));
  });
  const layout = computed<MapLayout | null>(() => {
    const fn = layoutModule.value?.layoutMap;
    const list = boxes.value;
    if (!fn || list.length === 0) return null;
    const names = new Set(list.map((b) => b.name));
    const edges = shown.value
      .filter((r) => names.has(r.source.collection) && names.has(r.target.collection))
      .map((r) => ({ source: r.source.collection, target: r.target.collection }));
    return fn({ boxes: list.map((b) => ({ name: b.name, height: boxHeight(b) })), edges });
  });

  const rail = computed(() =>
    buildRail(
      map.value?.collections ?? [],
      visibleRelationships(map.value?.relationships ?? [], 'default'),
      railFilter.value
    )
  );
  const selectedRelationship = computed(() => {
    const s = selection.value;
    if (s?.kind !== 'relationship') return null;
    return map.value?.relationships.find((r) => r.id === s.id) ?? null;
  });
  const selectedCollection = computed(() => {
    const s = selection.value;
    if (s?.kind !== 'collection') return null;
    return map.value?.collections.find((c) => c.name === s.name) ?? null;
  });

  /**
   * Select a collection and ask the canvas to bring it into view. A collection outside the
   * neighbourhood the map is narrowed to widens it back to the whole map first, or there would
   * be nothing to bring into view.
   */
  function locateCollection(name: string) {
    const narrowed = focus.peek();
    if (narrowed && !neighbourhood(shown.peek(), narrowed, hops.peek()).has(name)) {
      focus.set(null);
      viewport.set(null);
    }
    selection.set({ kind: 'collection', name });
    locate.set({ name, seq: ++locateSeq });
  }

  /** "Show on Database Map" from elsewhere: a relationship, or a collection. */
  function answerFocus(request: DatabaseMapFocus) {
    view.set('map');
    if (request.relationshipId) {
      selection.set({ kind: 'relationship', id: request.relationshipId });
      const source = map.peek()?.relationships.find((r) => r.id === request.relationshipId);
      if (source) locate.set({ name: source.source.collection, seq: ++locateSeq });
    } else if (request.collection) locateCollection(request.collection);
  }

  /**
   * Moves the selection before a save, and gives back the undo for a failed save. The undo puts
   * `previous` back only while the selection is still the one set here, so a later click stays.
   */
  function moveSelection(next: MapSelection): () => void {
    const previous = selection.peek();
    selection.set(next);
    return () => {
      if (selection.peek() === next) selection.set(previous);
    };
  }

  return {
    view,
    fieldsMode,
    show,
    shown,
    dismissedCount,
    possibleCount,
    expanded,
    selectedCollectionName,
    only,
    boxes,
    layout,
    viewport,
    locate,
    focus,
    hops,
    rail,
    railFilter,
    selection,
    selectedRelationship,
    selectedCollection,
    locateCollection,
    answerFocus,
    moveSelection,
    /** Narrow the map to a collection's neighbourhood, or `null` for the whole map again. */
    setFocus(next: string | null) {
      focus.set(next);
      // The camera belonged to the other drawing; the next one is fitted.
      viewport.set(null);
      if (next) selection.set({ kind: 'collection', name: next });
    },
    toggleExpanded(collection: string) {
      const next = new Set(expanded.peek());
      if (next.has(collection)) next.delete(collection);
      else next.add(collection);
      expanded.set(next);
    }
  };
}

export type MapCanvas = ReturnType<typeof createMapCanvas>;
