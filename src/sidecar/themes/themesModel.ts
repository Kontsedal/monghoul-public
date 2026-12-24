import { getBuiltInThemes } from '../../shared/theme/defaults';
import type * as schema from '../platform/storage/schema';
import type { UIStateModel } from '../workspace/uiState/uiStateModel';
import type { ThemeConfig, ThemesRepository } from './themesRepository';

const BUILT_IN_THEMES = getBuiltInThemes();
const BUILT_IN_IDS = new Set(BUILT_IN_THEMES.map((t) => t.id));

function builtInToTheme(t: (typeof BUILT_IN_THEMES)[number]): schema.Theme {
  return {
    id: t.id,
    name: t.name,
    config: t as unknown as Record<string, unknown>,
    isBuiltIn: true,
    createdAt: new Date(0),
    updatedAt: new Date(0)
  };
}

export class ThemesModel {
  private repository: ThemesRepository;
  /** The writer of `ui_state`: the active theme is stored there. */
  private uiState: Pick<UIStateModel, 'setActiveThemeId'>;
  constructor(repository: ThemesRepository, uiState: Pick<UIStateModel, 'setActiveThemeId'>) {
    this.repository = repository;
    this.uiState = uiState;
  }

  /**
   * Get all themes (hardcoded built-in + custom from DB)
   */
  async getAll(): Promise<schema.Theme[]> {
    const builtIn = BUILT_IN_THEMES.map(builtInToTheme);
    const custom = await this.repository.getAll();
    return [...builtIn, ...custom];
  }

  /**
   * Get theme by ID — checks built-in first, then DB
   */
  async getById(id: string): Promise<schema.Theme | null> {
    const builtIn = BUILT_IN_THEMES.find((t) => t.id === id);
    if (builtIn) return builtInToTheme(builtIn);
    return this.repository.getById(id);
  }

  async getActiveThemeId(): Promise<string | null> {
    return this.repository.getActiveThemeId();
  }

  /**
   * The writes of the active theme id, one after another. A conditional write reads and then
   * writes, and a plain write between the two would make its check stale.
   */
  private activeWrites: Promise<unknown> = Promise.resolve();

  private serialActiveWrite<T>(write: () => Promise<T>): Promise<T> {
    const next = this.activeWrites.then(write, write);
    this.activeWrites = next.catch(() => undefined);
    return next;
  }

  async setActiveThemeId(themeId: string | null): Promise<void> {
    await this.serialActiveWrite(() => this.uiState.setActiveThemeId(themeId));
  }

  /**
   * Activate `themeId` only while `expectedActiveId` is still the active theme and `themeId`
   * still exists. The theme library's Undo uses it: an Undo must not bring back a deleted theme
   * or replace a theme another window applied since. It returns the activated theme.
   */
  async setActiveThemeIdIf(
    themeId: string,
    expectedActiveId: string
  ): Promise<
    { applied: true; theme: schema.Theme } | { applied: false; reason: 'changed' | 'missing' }
  > {
    return this.serialActiveWrite(async () => {
      if ((await this.repository.getActiveThemeId()) !== expectedActiveId) {
        return { applied: false as const, reason: 'changed' as const };
      }
      const theme = await this.getById(themeId);
      if (!theme) return { applied: false as const, reason: 'missing' as const };
      await this.uiState.setActiveThemeId(themeId);
      return { applied: true as const, theme };
    });
  }

  /**
   * Create a new custom theme (rejects built-in IDs)
   */
  async create(theme: { id: string; name: string; config: ThemeConfig }): Promise<schema.Theme> {
    if (BUILT_IN_IDS.has(theme.id)) {
      throw new Error(`Cannot create theme with built-in ID ${theme.id}`);
    }
    return this.repository.create({
      ...theme,
      isBuiltIn: false
    });
  }

  /**
   * Update an existing custom theme (rejects built-in)
   */
  async update(
    id: string,
    updates: {
      name?: string;
      config?: ThemeConfig;
    }
  ): Promise<void> {
    if (BUILT_IN_IDS.has(id)) {
      throw new Error(`Cannot update built-in theme ${id}`);
    }
    await this.repository.update(id, updates);
  }

  /**
   * Delete a theme (only custom themes)
   */
  async delete(id: string): Promise<void> {
    if (BUILT_IN_IDS.has(id)) {
      throw new Error(`Cannot delete built-in theme ${id}`);
    }
    await this.repository.delete(id);
  }
}
