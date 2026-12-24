/**
 * The details of one SQL object, one window for every engine: an engine gives its describe query,
 * the object's quoted name, its kind's word and its Browse (`createCatalogDetailsController`).
 *
 * It reads `providerCatalog.describe` for the locator captured when the menu opened. Refresh asks
 * again; an error keeps the object's name and offers Retry. Copy qualified name copies the
 * engine's quoted name, never a credential. The read is keyed by the profile's revision, so an
 * answer from before an edit never shows. A profile that saves no password
 * asks for it once, then reads again; Retry asks again.
 */
import { computed, createQuery, defineController, type Query, signal } from '@kontsedal/olas-core';
import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import { askSessionPassword } from '@renderer/workspace/providers/sessionPassword';
import { COPIED_CUT_DDL_TEXT, COPIED_DDL_TEXT } from '@renderer/workspace/providers/sql/copySqlDdl';
import type { DraftSourceLocator } from '@shared/providers/providerTab';

/** Why the details are not there. */
export interface CatalogDetailsProblem {
  kind: 'denied' | 'missing' | 'password' | 'error' | 'connection';
  message: string;
}

/** Browse as the description says it: available, or why not. */
export type CatalogDetailsBrowse =
  { state: 'available' } | { state: 'unavailable'; reason: string };

export interface CatalogDetailsProps<Locator> {
  connectionId: string;
  connectionName: string;
  locator: Locator;
  /** From the modal system's context. */
  modalId: string;
}

/** What an engine gives its details window. */
export interface CatalogDetailsEngine<Locator, Description, Browse extends CatalogDetailsBrowse> {
  /** The describe read, keyed by the profile, the revision the window read and the locator. */
  query: Query<[string, number, Locator], Description>;
  /**
   * The CREATE text read, for the kinds `hasDdl` names. It reads once the
   * description has loaded, so a refused or missing object fails once, in the description.
   */
  ddl?: {
    query: Query<[string, number, Locator], { text: string; truncated: boolean }>;
    hasDdl(locator: Locator): boolean;
  };
  /** The engine's quoted qualified name. */
  nameOf(locator: Locator): string;
  /** The kind's word in the title: `Table`. */
  kindLabelOf(locator: Locator): string;
  /** Browse as the description says it; null for a kind with no Browse. */
  browseOf(description: Description): Browse | null;
  /** What Browse opens: the locator as a Browse source. */
  browseLocatorOf(locator: Locator): DraftSourceLocator;
}

export function createCatalogDetailsController<
  Locator,
  Description,
  Browse extends CatalogDetailsBrowse
>(engine: CatalogDetailsEngine<Locator, Description, Browse>) {
  return defineController((ctx, props: CatalogDetailsProps<Locator>) => {
    const { connectionId, locator } = props;
    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const profile = computed(() =>
      (summaries.data.value ?? []).find((row) => row.id === connectionId)
    );
    const sub = createQuery(ctx, engine.query, {
      key: () =>
        [connectionId, profile.value?.configRevision ?? 0, locator] as [string, number, Locator],
      enabled: () => profile.value !== undefined
    });

    const description = computed<Description | undefined>(() => sub.data.value);
    const ddlSub = engine.ddl?.hasDdl(locator)
      ? createQuery(ctx, engine.ddl.query, {
          key: () =>
            [connectionId, profile.value?.configRevision ?? 0, locator] as [
              string,
              number,
              Locator
            ],
          enabled: () => sub.data.value !== undefined
        })
      : null;
    const ddl = computed(() => ddlSub?.data.value ?? null);
    const ddlProblem = computed(() => {
      const error = ddlSub?.error.value;
      return error === undefined || error === null
        ? null
        : error instanceof Error
          ? error.message
          : String(error);
    });
    const problem = computed<CatalogDetailsProblem | null>(() => {
      // The profile list holds no profile for it: the connection was deleted, so nothing reads.
      // Without this the modal would show an empty body.
      if (summaries.data.value !== undefined && profile.value === undefined) {
        return { kind: 'connection', message: 'It was deleted. Close this window.' };
      }
      const error = sub.error.value;
      if (error === undefined) return null;
      const code = catalogErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      if (code === 'CATALOG_ACCESS_DENIED' || code === 'FORBIDDEN')
        return { kind: 'denied', message };
      if (code === 'CATALOG_NOT_FOUND' || code === 'NOT_FOUND') return { kind: 'missing', message };
      if (code === 'PASSWORD_REQUIRED') {
        return { kind: 'password', message: 'The connection does not save its password.' };
      }
      return { kind: 'error', message };
    });

    /** Asks for the password, then reads again when the user gave one. */
    async function askAndRead(): Promise<void> {
      const shown = profile.peek();
      if (shown && (await askSessionPassword(ctx.deps, shown))) void sub.refetch().catch(() => {});
    }
    // The first read that needs a password asks once by itself, as the tree's listings do.
    const asked = signal(false);
    ctx.effect(() => {
      if (problem.value?.kind !== 'password' || asked.peek()) return;
      asked.set(true);
      void askAndRead();
    });

    const name = computed(() => engine.nameOf(locator));
    const browse = computed<Browse | null>(() => {
      const described = description.value;
      return described === undefined ? null : engine.browseOf(described);
    });

    return {
      connectionName: props.connectionName,
      locator,
      kindLabel: engine.kindLabelOf(locator),
      name,
      description,
      problem,
      loading: sub.isLoading,
      refreshing: sub.isFetching,
      /** Refresh and Retry: the server is asked again, after the password when it needs one. */
      refresh(): void {
        if (problem.peek()?.kind === 'password') void askAndRead();
        else void sub.refetch().catch(() => {});
        // The CREATE text reads again too.
        void ddlSub?.refetch().catch(() => {});
      },
      browse,
      /** Open the object's SELECT draft, or the one already open, and close the modal. */
      openBrowse(): void {
        if (browse.peek()?.state !== 'available') return;
        void openProviderDraft(ctx.deps, connectionId, engine.browseLocatorOf(locator)).then(
          (tabId) => {
            if (tabId) ctx.deps.modals.close(props.modalId);
          }
        );
      },
      /** The CREATE text, absent for a kind with none. */
      hasDdl: ddlSub !== null,
      ddl,
      ddlProblem,
      ddlLoading: computed(() => ddlSub?.isLoading.value ?? false),
      copyDdl(): void {
        const shown = ddl.peek();
        if (!shown) return;
        void ctx.deps.clipboard
          .writeText(shown.text)
          .then(() =>
            ctx.deps.toast.success(shown.truncated ? COPIED_CUT_DDL_TEXT : COPIED_DDL_TEXT)
          )
          .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
      },
      /**
       * Copy a definition the description holds (a view's query, SQLite's or ClickHouse's CREATE
       * text) with the toasts of Copy DDL, for the Copy in the Definition tab's head.
       */
      copyDefinition(text: string, truncated: boolean): void {
        void ctx.deps.clipboard
          .writeText(text)
          .then(() => ctx.deps.toast.success(truncated ? COPIED_CUT_DDL_TEXT : COPIED_DDL_TEXT))
          .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
      },
      copyName(): void {
        void ctx.deps.clipboard
          .writeText(name.peek())
          .then(() => ctx.deps.toast.success('Copied to clipboard'))
          .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
      },
      close: () => ctx.deps.modals.close(props.modalId)
    };
  });
}
