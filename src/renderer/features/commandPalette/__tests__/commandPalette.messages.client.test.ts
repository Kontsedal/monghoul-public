import {
  coverageNoteOf,
  emptyNoteOf,
  type NoteInputs,
  PALETTE_TEXT
} from '@renderer/features/commandPalette/commandPalette.messages';
import {
  engineOfRow,
  enginesOf,
  reconcileConnection,
  rowsOfType,
  typeChoices
} from '@renderer/features/commandPalette/commandPalette.typeFilter';
import type { ConnectionCandidate } from '@renderer/features/commandPalette/commandPalette.types';
import { connectionRow } from '@tests/helpers/client/paletteRows';
import { describe, expect, it } from 'vitest';

/**
 * The palette's words about its cached SQL objects and its Database type filter: never "does not
 * exist", one text per state, and Open catalog only where it can name one profile.
 */

const profile = (id: string, providerId: string) => ({
  id,
  providerId,
  name: id,
  color: null,
  sortOrder: 0,
  configRevision: 1,
  availability: 'available' as const
});
const PG = profile('pg1', 'postgresql');
const PG2 = profile('pg2', 'postgresql');
const MONGO = profile('m1', 'mongodb');

const object = (connectionId: string) => ({ connectionId }) as never;
const entry = (connectionId: string, parentKey: string, state: string) =>
  ({ connectionId, parentKey, state, listedAt: 1 }) as never;

const inputs = (over: Partial<NoteInputs>): NoteInputs => ({
  index: { objects: [], coverage: [], truncated: false },
  indexFailed: false,
  profiles: [PG],
  connectionFilter: null,
  typeFilter: null,
  detached: false,
  sqlMatched: true,
  ...over
});

describe('coverageNoteOf', () => {
  it('says nothing with no SQL profile in scope', () => {
    expect(coverageNoteOf(inputs({ profiles: [MONGO] }))).toBeNull();
    expect(coverageNoteOf(inputs({ profiles: [MONGO, PG], typeFilter: 'mongodb' }))).toBeNull();
  });

  it('says the search covers cached items when a parent is partial, stale or never listed', () => {
    for (const state of ['partial', 'stale', 'never']) {
      const note = coverageNoteOf(
        inputs({
          index: {
            objects: [object('pg1')],
            coverage: [entry('pg1', 'root', 'complete'), entry('pg1', 's', state)],
            truncated: false
          }
        })
      );
      expect(note).toEqual({ text: PALETTE_TEXT.partial, openCatalogFor: 'pg1' });
    }
  });

  it('says nothing of a never listed parent over matches of other engines only, but a cut or failed index still speaks', () => {
    const never = {
      objects: [object('pg1')],
      coverage: [entry('pg1', 'root', 'complete'), entry('pg1', 's', 'never')],
      truncated: false
    };
    expect(coverageNoteOf(inputs({ index: never, sqlMatched: false }))).toBeNull();
    expect(coverageNoteOf(inputs({ index: never, sqlMatched: true }))?.text).toBe(
      PALETTE_TEXT.partial
    );
    expect(
      coverageNoteOf(inputs({ index: { ...never, truncated: true }, sqlMatched: false }))?.text
    ).toBe(PALETTE_TEXT.partial);
    expect(coverageNoteOf(inputs({ indexFailed: true, sqlMatched: false }))?.retry).toBe(true);
  });

  it('says so when the index stopped at its bound, even with every parent complete', () => {
    const note = coverageNoteOf(
      inputs({
        index: {
          objects: [object('pg1')],
          coverage: [entry('pg1', 'root', 'complete')],
          truncated: true
        }
      })
    );
    expect(note?.text).toBe(PALETTE_TEXT.partial);
  });

  it('says nothing when every SQL catalog in scope is cached whole', () => {
    const note = coverageNoteOf(
      inputs({
        index: {
          objects: [object('pg1')],
          coverage: [entry('pg1', 'root', 'complete')],
          truncated: false
        }
      })
    );
    expect(note).toBeNull();
  });

  it('asks for a connection when two profiles are partly cached, and offers no button in a detached window', () => {
    const two = inputs({ profiles: [PG, PG2] });
    expect(coverageNoteOf(two)).toEqual({ text: PALETTE_TEXT.partialPickConnection });
    expect(coverageNoteOf({ ...two, connectionFilter: 'pg2' })).toEqual({
      text: PALETTE_TEXT.partial,
      openCatalogFor: 'pg2'
    });
    expect(coverageNoteOf({ ...two, detached: true })).toEqual({ text: PALETTE_TEXT.partial });
  });

  it('says the read failed and offers Retry', () => {
    expect(coverageNoteOf(inputs({ indexFailed: true }))).toEqual({
      text: PALETTE_TEXT.readFailed,
      retry: true
    });
  });
});

describe('emptyNoteOf', () => {
  it('keeps the old text for a workspace with no SQL profile', () => {
    expect(emptyNoteOf(inputs({ profiles: [MONGO] }))).toEqual({ text: PALETTE_TEXT.noResults });
  });

  it('says nothing is cached for a chosen profile that was never listed, and offers Open catalog', () => {
    const note = emptyNoteOf(inputs({ profiles: [MONGO, PG], connectionFilter: 'pg1' }));
    expect(note).toEqual({ text: PALETTE_TEXT.nothingCached, openCatalogFor: 'pg1' });
  });

  it('tells a known empty catalog from no match', () => {
    const empty = { objects: [], coverage: [entry('pg1', 'root', 'empty')], truncated: false };
    expect(emptyNoteOf(inputs({ index: empty }))).toEqual({ text: PALETTE_TEXT.knownEmpty });
    const whole = {
      objects: [object('pg1')],
      coverage: [entry('pg1', 'root', 'complete')],
      truncated: false
    };
    expect(emptyNoteOf(inputs({ index: whole }))).toEqual({ text: PALETTE_TEXT.noMatch });
  });

  it('says no match and what the search covers when the cache is partial', () => {
    const note = emptyNoteOf(
      inputs({
        index: {
          objects: [object('pg1')],
          coverage: [entry('pg1', 's', 'stale')],
          truncated: false
        }
      })
    );
    expect(note).toEqual({
      text: `${PALETTE_TEXT.noMatch} ${PALETTE_TEXT.partial}`,
      openCatalogFor: 'pg1'
    });
  });

  it('does not call a cut profile never listed', () => {
    const cut = { objects: [], coverage: [], truncated: true };
    expect(emptyNoteOf(inputs({ index: cut, connectionFilter: 'pg1' }))).toEqual({
      text: `${PALETTE_TEXT.noMatch} ${PALETTE_TEXT.partial}`,
      openCatalogFor: 'pg1'
    });
    const listed = { objects: [], coverage: [entry('pg1', 'root', 'complete')], truncated: true };
    expect(emptyNoteOf(inputs({ index: listed }))?.text).toBe(
      `${PALETTE_TEXT.noMatch} ${PALETTE_TEXT.partial}`
    );
  });

  it('names the kinds no listing cached, in the tree order, over results and over none', () => {
    const index = {
      objects: [object('pg1')],
      coverage: [
        entry('pg1', 'root', 'complete'),
        { ...(entry('pg1', 's1', 'never') as object), missing: ['type', 'function'] } as never,
        { ...(entry('pg1', 's2', 'never') as object), missing: ['sequence', 'function'] } as never,
        // Another profile's missing kinds are not named while the filter leaves it out.
        { ...(entry('pg2', 's3', 'never') as object), missing: ['procedure'] } as never
      ],
      truncated: false
    };
    const scoped = inputs({ index, profiles: [PG, PG2], connectionFilter: 'pg1' });
    expect(coverageNoteOf(scoped)).toEqual({
      text: `${PALETTE_TEXT.partial} Sequences, functions and types are not cached yet.`,
      openCatalogFor: 'pg1'
    });
    expect(emptyNoteOf(scoped)).toEqual({
      text: `${PALETTE_TEXT.noMatch} ${PALETTE_TEXT.partial} Sequences, functions and types are not cached yet.`,
      openCatalogFor: 'pg1'
    });
    // One kind.
    const one = { ...index, coverage: index.coverage.filter((_, i) => i === 0 || i === 3) };
    expect(coverageNoteOf(inputs({ index: one, profiles: [PG2] }))?.text).toBe(
      `${PALETTE_TEXT.partial} Procedures are not cached yet.`
    );
  });

  it('never says an object does not exist', () => {
    for (const text of Object.values(PALETTE_TEXT)) {
      expect(text.toLowerCase()).not.toContain('not exist');
      expect(text).not.toContain('—');
    }
  });
});

describe('the type filter', () => {
  const engines = enginesOf([MONGO, PG]);
  const row = (over: Partial<ConnectionCandidate>) =>
    connectionRow({ id: 'r', connectionId: '', connectionName: '', ...over });

  it('takes a row engine from the row, else from its connection, else none', () => {
    expect(engineOfRow(row({ providerId: 'redis' }), engines)).toBe('redis');
    expect(engineOfRow(row({ connectionId: 'pg1' }), engines)).toBe('postgresql');
    expect(engineOfRow(row({ connectionId: 'm1' }), engines)).toBe('mongodb');
    expect(engineOfRow(row({}), engines)).toBeUndefined();
  });

  it('keeps every row with All types, and leaves a row with no connection out of a type', () => {
    const rows = [row({ connectionId: 'm1' }), row({ connectionId: 'pg1' }), row({})];
    expect(rowsOfType(rows, null, engines)).toHaveLength(3);
    expect(rowsOfType(rows, 'postgresql', engines)).toEqual([rows[1]]);
  });

  it('offers the engines that have a profile, in a fixed order, and none for one engine', () => {
    expect(typeChoices([PG, MONGO], null)).toEqual(['mongodb', 'postgresql']);
    expect(typeChoices([PG], null)).toEqual([]);
    // A chosen type stays a choice after its last profile is removed.
    expect(typeChoices([MONGO], 'postgresql')).toEqual(['mongodb', 'postgresql']);
  });

  it('clears a connection of another engine, keeps one of the same, and keeps a removed one', () => {
    expect(reconcileConnection('postgresql', 'm1', engines)).toBeNull();
    expect(reconcileConnection('postgresql', 'pg1', engines)).toBe('pg1');
    expect(reconcileConnection('postgresql', 'gone', engines)).toBe('gone');
    expect(reconcileConnection(null, 'm1', engines)).toBe('m1');
  });
});
