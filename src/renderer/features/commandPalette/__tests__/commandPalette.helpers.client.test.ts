/**
 * The command palette's RANKING rules.
 *
 * The user-visible behaviour (the 50-row cap, the 10-row recents limit, the pre-cap pill counts)
 * is pinned in the controller test. The constants that decide the order *between* results are
 * pinned here: `TYPE_WEIGHT`'s six tiebreaker weights, the title-×3 and breadcrumb-×1.5
 * multipliers, the flat `12` code baseline and the +5 pinned boost.
 *
 * These cases assert ORDER and relative magnitude rather than absolute scores. The numbers are
 * tuning knobs and should stay tunable; what must not change silently is which result a user sees
 * first.
 */
import { scoreItem } from '@renderer/features/commandPalette/commandPalette.helpers';
import type {
  PaletteCandidate,
  PaletteCategory
} from '@renderer/features/commandPalette/commandPalette.types';
import {
  closedTabRow,
  commandRow,
  connectionRow,
  favoriteRow,
  mongoCollectionRow,
  mongoDatabaseRow,
  openTabRow
} from '@tests/helpers/client/paletteRows';
import { describe, expect, it } from 'vitest';

/**
 * A row whose TITLE is `alpha` for the given category, with the same `alpha` breadcrumb throughout
 * — so the only thing left to separate two of these is `TYPE_WEIGHT`. The title is the row's
 * `label`, which its builder sets.
 */
function row(type: PaletteCategory, overrides: Partial<PaletteCandidate> = {}): PaletteCandidate {
  const base = { id: `${type}-1`, connectionId: 'conn-1', connectionName: 'alpha', label: 'alpha' };
  const built: Record<PaletteCategory, () => PaletteCandidate> = {
    openTab: () => openTabRow(base),
    closedTab: () => closedTabRow(base),
    favoriteQuery: () => favoriteRow(base),
    collection: () => mongoCollectionRow({ ...base, dbName: '', collectionName: 'alpha' }),
    database: () => mongoDatabaseRow({ ...base, dbName: 'alpha' }),
    connection: () => connectionRow(base),
    command: () => commandRow(base)
  };
  return { ...built[type](), ...overrides } as PaletteCandidate;
}

const scoreOf = (result: PaletteCandidate, query = 'alpha'): number => {
  const scored = scoreItem(result, query);
  if (!scored) throw new Error(`expected ${result.category} to match "${query}"`);
  return scored.score;
};

describe('scoreItem — the title it scores', () => {
  it("scores the row's label, the title the view prints", () => {
    expect(scoreItem(row('openTab', { label: 'orders' }), 'orders')?.matchedIn).toBe('title');
    expect(scoreItem(row('openTab', { label: 'orders' }), 'orders')?.titlePositions).toEqual([
      0, 1, 2, 3, 4, 5
    ]);
  });
});

describe('scoreItem — no match', () => {
  it('returns null when nothing matches', () => {
    expect(scoreItem(row('openTab'), 'zzzz')).toBeNull();
  });

  it('matches on the breadcrumb alone, with no title hit', () => {
    const result = scoreItem(
      row('openTab', { label: 'untitled', dbName: 'shop' } as Partial<PaletteCandidate>),
      'shop'
    );
    expect(result).not.toBeNull();
  });
});

describe('scoreItem — TYPE_WEIGHT decides between equal matches', () => {
  /**
   * The documented intent is "only nudges ordering between equally-scored matches", so
   * this is the case that holds it to that: six rows that differ ONLY in type, ranked.
   * Re-tuning a weight is fine; reordering these is a product change.
   */
  it('ranks the six types in their documented order', () => {
    const order: PaletteCategory[] = [
      'openTab',
      'favoriteQuery',
      'collection',
      'closedTab',
      'database',
      'connection'
    ];
    // Fed in REVERSE and sorted back. Feeding them in the expected order would be vacuous:
    // `Array.prototype.sort` is stable, so an all-zero weight table would leave the input untouched
    // and the case would pass against no tiebreaker at all.
    const ranked = [...order]
      .reverse()
      .map((type) => ({ type, score: scoreOf(row(type)) }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.type);

    expect(ranked).toEqual(order);
  });

  it('separates every adjacent pair rather than tying any of them', () => {
    // A weight table with two equal entries would still pass the ordering case above on
    // a stable sort, and the tie would surface as arbitrary ordering in the UI instead.
    const scores = (
      ['openTab', 'favoriteQuery', 'collection', 'closedTab', 'database', 'connection'] as const
    ).map((type) => scoreOf(row(type)));
    expect(new Set(scores).size).toBe(scores.length);
  });
});

describe('scoreItem — where the match landed matters more than the type', () => {
  it('ranks a title match above the same word in the breadcrumb', () => {
    // ×3 against ×1.5. Both rows are the SAME type, so `TYPE_WEIGHT` cannot be what
    // separates them.
    const inTitle = scoreOf(row('collection'));
    const inBreadcrumbOnly = scoreOf(
      row('collection', {
        label: 'untitled',
        collectionName: 'untitled',
        dbName: 'alpha'
      } as Partial<PaletteCandidate>)
    );
    expect(inTitle).toBeGreaterThan(inBreadcrumbOnly);
  });

  it('outranks the type weight it would otherwise lose to', () => {
    // A `connection` (weight 0) matching in its title beats an `openTab` (weight 3)
    // matching only in its breadcrumb — the multipliers dominate the tiebreaker, which is
    // the whole reason the weights are described as a nudge.
    const titleOnConnection = scoreOf(row('connection'));
    const breadcrumbOnOpenTab = scoreOf(
      row('openTab', { label: 'untitled', dbName: 'alpha' } as Partial<PaletteCandidate>)
    );
    expect(titleOnConnection).toBeGreaterThan(breadcrumbOnOpenTab);
  });
});

describe('scoreItem — the code-match baseline', () => {
  it('matches on code alone and carries the snippet', () => {
    const scored = scoreItem(
      row('favoriteQuery', { label: 'untitled', code: 'db.orders.find({})' }),
      'orders'
    );
    expect(scored).not.toBeNull();
    expect(scored?.snippet).toBeTruthy();
  });

  it('ranks a code-only match BELOW a title match of the same query', () => {
    // The flat `12` baseline against title ×3. A code hit is a weaker signal than the
    // name a user was probably typing, and this is the assertion that keeps it that way.
    const codeOnly = scoreOf(
      row('favoriteQuery', { label: 'untitled', code: 'db.alpha.find({})' }),
      'alpha'
    );
    const inTitle = scoreOf(row('favoriteQuery'));
    expect(codeOnly).toBeLessThan(inTitle);
  });
});

describe('scoreItem — the pinned boost', () => {
  it('lifts a pinned row above its unpinned twin', () => {
    expect(scoreOf(row('collection', { isPinned: true }))).toBeGreaterThan(
      scoreOf(row('collection'))
    );
  });

  it('outweighs the whole type-weight spread, so a pin cannot be buried by type', () => {
    // +5 against a table spanning 0..3. A pinned connection therefore beats an unpinned
    // open tab on an otherwise equal match — which is what a user pinning something means.
    expect(scoreOf(row('connection', { isPinned: true }))).toBeGreaterThan(scoreOf(row('openTab')));
  });
});
