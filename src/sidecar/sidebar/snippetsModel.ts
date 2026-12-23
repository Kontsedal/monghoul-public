import { getDefaultSnippets } from '../../shared/snippetDefaults';
import type { Snippet, SnippetsRepository } from './snippetsRepository';

export type { Snippet };

export class SnippetsModel {
  private repository: SnippetsRepository;
  constructor(repository: SnippetsRepository) {
    this.repository = repository;
  }

  async getAll(): Promise<Snippet[]> {
    const count = await this.repository.count();
    if (count === 0) {
      return getDefaultSnippets();
    }
    return this.repository.getAll();
  }

  async add(data: {
    id?: string;
    name: string;
    description: string;
    code: string;
    isDefaultQuery?: boolean;
  }): Promise<Snippet> {
    await this.materializeIfNeeded();
    // As `update` does, `add` clears the previous default first. Two rows carrying the flag would
    // read as the older default, and `remove` would refuse to delete either.
    if (data.isDefaultQuery) await this.clearDefaultExcept(null);
    return this.repository.add(data);
  }

  async update(
    id: string,
    updates: {
      name?: string;
      description?: string;
      code?: string;
      isDefaultQuery?: boolean;
    }
  ): Promise<void> {
    await this.materializeIfNeeded();
    if (updates.isDefaultQuery) await this.clearDefaultExcept(id);
    await this.repository.update(id, updates);
  }

  /** Take the default flag off every snippet but one — the two writers that set it share this. */
  private async clearDefaultExcept(keepId: string | null): Promise<void> {
    for (const snippet of await this.repository.getAll()) {
      if (snippet.isDefaultQuery && snippet.id !== keepId) {
        await this.repository.update(snippet.id, { isDefaultQuery: false });
      }
    }
  }

  async remove(id: string): Promise<void> {
    await this.materializeIfNeeded();
    const snippet = await this.repository.getById(id);
    if (snippet?.isDefaultQuery) {
      throw new Error('Cannot remove the default query snippet');
    }
    await this.repository.remove(id);
  }

  async reorder(ids: string[]): Promise<void> {
    await this.materializeIfNeeded();
    await this.repository.reorder(ids);
  }

  async resetToDefaults(): Promise<void> {
    await this.repository.removeAll();
  }

  /**
   * If the DB is empty (using defaults), materialize the defaults into the DB
   * before performing any write operation.
   */
  private async materializeIfNeeded(): Promise<void> {
    const count = await this.repository.count();
    if (count === 0) {
      await this.repository.addMany(getDefaultSnippets());
    }
  }
}
