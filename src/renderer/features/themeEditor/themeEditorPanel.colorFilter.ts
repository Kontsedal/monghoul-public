/**
 * The refine step's colour filter: a search over the 49 colour fields and a Modified only view.
 *
 * Pure functions, no signals. The controller derives which fields changed in the session
 * (`modifiedColors`), and the view keeps the search text as its own UI state and asks
 * `matchesColorQuery` for each field.
 */
import {
  COLOR_GROUPS,
  MONGO_TYPES,
  storedTypeColor,
  type ThemeConfig
} from '@renderer/theme/types';
import { parseCssColor, type RGBA } from '@shared/theme/colorParse';

/** The fields of the session that differ from where it started, by root token and by type. */
export interface ModifiedColors {
  colors: ReadonlySet<string>;
  types: ReadonlySet<string>;
}

export const NO_MODIFIED_COLORS: ModifiedColors = { colors: new Set(), types: new Set() };

/** A token's name as the field shows it: `foregroundSecondary` reads "Foreground Secondary". */
export function colorFieldLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (s) => s.toUpperCase())
    .trim();
}

const sameRgba = (a: RGBA, b: RGBA): boolean =>
  a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

/**
 * Whether two stored colours are one colour. Two forms of one value are the same colour:
 * `#abc`, `#AABBCC` and `rgb(170, 187, 204)` (`parseCssColor`). Text that is not a colour, such
 * as a token reference, compares as text.
 */
const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'string' && typeof b === 'string') {
    const ca = parseCssColor(a);
    const cb = parseCssColor(b);
    if (ca && cb) return sameRgba(ca, cb);
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return JSON.stringify(a) === JSON.stringify(b);
};

/**
 * Which colour fields the draft changed since the session's start, the theme Revert restores.
 * A type colour is compared as the grid paints it (`storedTypeColor`), so a type that inherits
 * an older type's colour is not modified until its own colour moves.
 */
export function modifiedColors(
  base: ThemeConfig | null,
  draft: ThemeConfig | null
): ModifiedColors {
  if (!base || !draft) return NO_MODIFIED_COLORS;
  const colors = new Set<string>();
  for (const group of COLOR_GROUPS) {
    for (const key of group.keys) {
      if (!same(base.colors[key], draft.colors[key])) colors.add(key);
    }
  }
  const types = new Set<string>();
  for (const type of MONGO_TYPES) {
    if (!same(storedTypeColor(base.colors, type), storedTypeColor(draft.colors, type))) {
      types.add(type);
    }
  }
  return colors.size === 0 && types.size === 0 ? NO_MODIFIED_COLORS : { colors, types };
}

/**
 * Whether a colour field matches the search text: its token name, the label it shows, or its
 * value, without case. A search that is a whole colour also matches a field of the same colour
 * in another form, so `#abc` finds `#AABBCC` and `rgb(170, 187, 204)`. An empty search matches
 * every field.
 */
export function matchesColorQuery(
  query: string,
  field: { key: string; label: string; value: string }
): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  if ([field.key, field.label, field.value].some((text) => text.toLowerCase().includes(q))) {
    return true;
  }
  const wanted = parseCssColor(q);
  const value = wanted ? parseCssColor(field.value) : null;
  return wanted !== null && value !== null && sameRgba(wanted, value);
}
