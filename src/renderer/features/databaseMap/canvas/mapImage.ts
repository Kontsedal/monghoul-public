/**
 * What Export image draws: which boxes, with which rows, in which theme's colours. The drawing
 * itself is `mapSvg.ts`; this file makes the choices the dialog offers into its input.
 */
import { mongoTypeVariable } from '@renderer/theme/mongoTypes';
import { themeToCSSVariables } from '@renderer/theme/resolver';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import type { ThemeConfig } from '@shared/theme/types';
import { buildBoxes, type FieldsMode, neighbourhood, shownTier } from '../mapModel';
import { boxHeight } from './mapGeometry';
import type { layoutMap } from './mapLayout';
import { renderMapSvg, type SvgColors } from './mapSvg';

/** Whole map, what the tab shows now, or one collection and the ones it touches. */
export type ImageScope = 'whole' | 'screen' | 'neighbours';

export type ImageChoices = {
  scope: ImageScope;
  fieldsMode: FieldsMode;
  /** Every field, with no "more fields" row. */
  everyField: boolean;
  types: boolean;
  title: boolean;
  legend: boolean;
  likely: boolean;
  findingMarks: boolean;
};

/** What the tab shows now, handed to the dialog when it opens. */
export type ScreenState = {
  fieldsMode: FieldsMode;
  expanded: readonly string[];
  /** The collections drawn, when the map is narrowed to one collection and its neighbours. */
  only?: readonly string[];
  /**
   * The references the tab draws under its Show choice. "Current view" draws these, so a map
   * showing the Possible ones exports them too; the other scopes draw the default set.
   */
  relationships?: readonly DatabaseMapRelationship[];
  selectedCollection?: string;
};

export function svgColorsFor(theme: ThemeConfig): SvgColors {
  const vars = themeToCSSVariables(theme);
  const tertiary = vars['--color-foreground-tertiary'] ?? '#888888';
  return {
    background: vars['--color-background'] ?? '#ffffff',
    box: vars['--color-background-secondary'] ?? '#f5f5f5',
    border: vars['--color-border'] ?? '#dddddd',
    text: vars['--color-foreground'] ?? '#111111',
    textSecondary: vars['--color-foreground-secondary'] ?? '#444444',
    textTertiary: tertiary,
    warning: vars['--color-warning'] ?? '#d97706',
    type: (type) => {
      if (!type || type === 'mixed' || type === 'unknown') return tertiary;
      const name = type.endsWith('[]') ? 'array' : type;
      return vars[mongoTypeVariable(name)] ?? tertiary;
    }
  };
}

export function buildMapImage(args: {
  map: DatabaseMap;
  /** What the map shows by default: Verified, Confirmed and Likely. */
  shown: readonly DatabaseMapRelationship[];
  screen: ScreenState;
  choices: ImageChoices;
  layout: typeof layoutMap;
  theme: ThemeConfig;
  title: string;
}): { svg: string; width: number; height: number } | null {
  const { map, screen, choices } = args;
  const base =
    choices.scope === 'screen' && screen.relationships ? screen.relationships : args.shown;
  const relationships = choices.likely
    ? base
    : base.filter((r) => {
        const tier = shownTier(r);
        return tier === 'verified' || tier === 'confirmed';
      });
  const only =
    choices.scope === 'screen' && screen.only
      ? new Set(screen.only)
      : choices.scope === 'neighbours' && screen.selectedCollection
        ? neighbourhood(relationships, screen.selectedCollection, 1)
        : undefined;
  const fieldsMode = choices.scope === 'screen' ? screen.fieldsMode : choices.fieldsMode;
  const expanded = new Set(
    choices.everyField
      ? map.collections.map((c) => c.name)
      : choices.scope === 'screen'
        ? screen.expanded
        : []
  );
  // Every field means no "more" row and no "fewer" row either: the image has nothing to click.
  const boxes = buildBoxes(map, relationships, fieldsMode, expanded, only).map((box) =>
    choices.everyField ? { ...box, hidden: 0, collapsible: false } : { ...box, collapsible: false }
  );
  if (boxes.length === 0) return null;
  const names = new Set(boxes.map((b) => b.name));
  const drawn = relationships.filter(
    (r) => names.has(r.source.collection) && names.has(r.target.collection)
  );
  const layout = args.layout({
    boxes: boxes.map((b) => ({ name: b.name, height: boxHeight(b) })),
    edges: drawn.map((r) => ({ source: r.source.collection, target: r.target.collection }))
  });
  return renderMapSvg({
    boxes,
    layout,
    relationships: drawn,
    options: {
      ...(choices.title ? { title: args.title } : {}),
      legend: choices.legend,
      types: choices.types,
      findingMarks: choices.findingMarks,
      colors: svgColorsFor(args.theme)
    }
  });
}
