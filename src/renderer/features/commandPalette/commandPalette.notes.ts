/**
 * The palette's notes about its cached SQL objects: the line above a search's results and the
 * list's text when a search finds nothing. A sibling module of the controller
 * (`client-architecture.md` "Splitting a big controller"); the words and the rules are
 * `commandPalette.messages.ts`.
 */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type { SqlCachedIndex } from '@renderer/data/queries/catalog/sqlCachedObjects';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import { coverageNoteOf, emptyNoteOf, type NoteInputs } from './commandPalette.messages';
import type { TypeFilter } from './commandPalette.typeFilter';

const EMPTY: never[] = [];

export interface PaletteNotesCollaborators {
  mode: ReadSignal<'recents' | 'search'>;
  hasResults: ReadSignal<boolean>;
  /** A SQL object or a SQL connection is among the rows the list shows. */
  sqlMatched: ReadSignal<boolean>;
  /** The shared local index's subscription: its data and its error. */
  index: { data: ReadSignal<SqlCachedIndex | undefined>; error: ReadSignal<unknown> };
  profiles: { data: ReadSignal<readonly ProfileSummary[] | undefined> };
  connectionFilter: ReadSignal<string | null>;
  typeFilter: ReadSignal<TypeFilter>;
  detached: boolean;
  /** Open catalog: shows the profile in the sidebar and lists nothing. */
  openCatalog: (connectionId: string) => void;
  /** Retry: reads the local cache again. */
  retry: () => void;
}

export function createPaletteNotes(collaborators: PaletteNotesCollaborators) {
  const { mode, hasResults, sqlMatched, index, profiles, connectionFilter, typeFilter, detached } =
    collaborators;
  const inputs = computed<NoteInputs>(() => ({
    index: index.data.value,
    indexFailed: index.error.value !== undefined && index.error.value !== null,
    profiles: profiles.data.value ?? EMPTY,
    connectionFilter: connectionFilter.value,
    typeFilter: typeFilter.value,
    detached,
    sqlMatched: sqlMatched.value
  }));
  /** The line above a search's results: what the search covers. */
  const coverageNote = computed(() =>
    mode.value === 'search' && hasResults.value ? coverageNoteOf(inputs.value) : null
  );
  /** The list's text when a search finds nothing. */
  const emptyNote = computed(() =>
    mode.value === 'search' && !hasResults.value ? emptyNoteOf(inputs.value) : null
  );
  /**
   * The note's action from the keyboard (`palette.note.action`): Retry, or Open catalog. False
   * when the note shown offers none, so the key press goes on.
   */
  function runNoteAction(): boolean {
    const note = emptyNote.peek() ?? coverageNote.peek();
    if (note?.retry) {
      collaborators.retry();
      return true;
    }
    if (note?.openCatalogFor !== undefined) {
      collaborators.openCatalog(note.openCatalogFor);
      return true;
    }
    return false;
  }
  return { coverageNote, emptyNote, runNoteAction };
}
