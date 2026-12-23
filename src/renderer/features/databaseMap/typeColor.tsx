/**
 * The colour a type word takes on the map and in the Collections view: its own type's, an
 * array's for `T[]`, none for `mixed`. A module of its own, because the map's node module imports
 * React Flow, which is loaded on demand, and the Collections view must not pull it in.
 */
import { getMongoTypeColorCSS } from '@renderer/theme';

export function typeColor(type: string): string {
  if (!type || type === 'mixed' || type === 'unknown') return 'var(--color-foreground-tertiary)';
  if (type.endsWith('[]')) return getMongoTypeColorCSS('array');
  return getMongoTypeColorCSS(type);
}
