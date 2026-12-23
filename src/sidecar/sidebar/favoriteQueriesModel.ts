import type { FavoriteRequest } from '@shared/providers/postgresql/postgresqlFavorite';
import type { FavoriteQueriesRepository, FavoriteQuery } from './favoriteQueriesRepository';
import type { SidebarTreeModel } from './sidebarTreeModel';

/**
 * The row shape belongs to the repository, which builds it. Re-exported here because the router
 * and `sidebarTree` import it from the model.
 */
export type { FavoriteQuery };

export class FavoriteQueriesModel {
  private repository: FavoriteQueriesRepository;
  /** A favorite's add and remove keep its sidebar node in their transaction. */
  private tree: SidebarTreeModel;
  constructor(repository: FavoriteQueriesRepository, tree: SidebarTreeModel) {
    this.repository = repository;
    this.tree = tree;
  }

  async getAll(): Promise<FavoriteQuery[]> {
    return this.repository.getAll();
  }

  /** One favorite, or null for an ID nothing holds. */
  getById(id: string): Promise<FavoriteQuery | null> {
    return this.repository.getById(id);
  }

  async add(
    /** The repository's own input: a PostgreSQL favorite adds its request. */
    params: Omit<Parameters<FavoriteQueriesRepository['add']>[0], 'id'>
  ): Promise<FavoriteQuery> {
    return this.repository.add(params, (tx, id) => this.tree.addItemNodeIn(tx, 'favorites', id));
  }

  /** The connection a query favorite runs on, set by the user. */
  assignConnection(
    id: string,
    connectionId: string,
    dbName: string,
    /** A PostgreSQL favorite's request with the new database. */
    request?: FavoriteRequest
  ): Promise<boolean> {
    return this.repository.assignConnection(id, connectionId, dbName, request);
  }

  async remove(id: string): Promise<void> {
    await this.repository.remove(id, (tx, removed) =>
      this.tree.removeItemNodesIn(tx, 'favorites', [removed])
    );
  }

  async update(
    id: string,
    /** The repository's own input: a PostgreSQL favorite's request and view too. */
    updates: Parameters<FavoriteQueriesRepository['update']>[1]
  ): Promise<void> {
    await this.repository.update(id, updates);
  }

  async updateLastUsed(id: string): Promise<void> {
    await this.repository.updateLastUsed(id);
  }
}
