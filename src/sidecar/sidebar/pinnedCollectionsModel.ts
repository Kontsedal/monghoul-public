import type { PinnedCollection, PinnedCollectionsRepository } from './pinnedCollectionsRepository';

export type { PinnedCollection };

/**
 * What the model hands out: the stored row plus `pinnedAt`.
 *
 * `pinnedAt` is an ADDITION rather than a rename — `createdAt` stays, because it is the column —
 * and it exists because that is the name the wire already uses: the `pinnedCollections:added`
 * event carries it (`shared/events.ts`) and `pin_list` documents it
 * (`mcp/tools/browsing/pinnedTools.ts`).
 */
export type PinnedCollectionRecord = PinnedCollection & {
  /** ISO timestamp of the pin. Same instant as `createdAt`, under the name the API uses. */
  pinnedAt: string;
};

export class PinnedCollectionsModel {
  private repository: PinnedCollectionsRepository;
  constructor(repository: PinnedCollectionsRepository) {
    this.repository = repository;
  }

  async getAll(): Promise<PinnedCollectionRecord[]> {
    const pinned = await this.repository.getAll();
    return pinned.map((p) => ({
      ...p,
      pinnedAt: p.createdAt // Use actual creation time, not current time
    }));
  }

  /** The repository's transaction steps, for the one pin writer (ProviderPinsModel). */
  get rows(): PinnedCollectionsRepository {
    return this.repository;
  }
}
