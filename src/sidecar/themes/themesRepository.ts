import { eq } from 'drizzle-orm';
import { logger } from '../platform/logger';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

// Mirrors the renderer's ThemeConfig; redefined here so the sidecar never imports renderer code.
export type ThemeConfig = Record<string, unknown>;

/**
 * `themes.config` is NOT NULL, but `jsonColumn` reads unparseable text as `null`
 * (`platform/storage/jsonColumn.ts`), which nothing downstream expects. It becomes `{}`, not a
 * dropped row: to the renderer `{}` overrides nothing (`theme/context.tsx`), so the theme keeps its
 * name and place, renders on the built-in palette, and can be saved back over the damaged value;
 * dropping the row would make a custom theme vanish.
 */
function themeRow(row: schema.Theme): schema.Theme {
  if (row.config !== null && typeof row.config === 'object') return row;

  logger.warn(
    { themeId: row.id },
    'Stored theme config is unreadable; the theme falls back to the built-in palette'
  );
  return { ...row, config: {} };
}

export class ThemesRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  // Persisted (custom) themes only — built-ins are merged in by ThemesModel.
  async getAll(): Promise<schema.Theme[]> {
    const rows = await this.db.query.themes.findMany({
      orderBy: (themes, { asc }) => [asc(themes.name)]
    });
    return rows.map(themeRow);
  }

  async getById(id: string): Promise<schema.Theme | null> {
    const row = await this.db.query.themes.findFirst({
      where: eq(schema.themes.id, id)
    });
    return row ? themeRow(row) : null;
  }

  async getActiveThemeId(): Promise<string | null> {
    const uiState = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return uiState?.activeThemeId ?? null;
  }

  async create(theme: {
    id: string;
    name: string;
    config: ThemeConfig;
    isBuiltIn?: boolean;
  }): Promise<schema.Theme> {
    await this.db
      .insert(schema.themes)
      .values({
        id: theme.id,
        name: theme.name,
        config: theme.config as unknown as Record<string, unknown>,
        isBuiltIn: theme.isBuiltIn ?? false,
        createdAt: new Date(),
        updatedAt: new Date()
      })
      .run();

    const created = await this.getById(theme.id);
    if (!created) {
      throw new Error(`Failed to create theme ${theme.id}`);
    }

    return created;
  }

  async update(
    id: string,
    updates: {
      name?: string;
      config?: ThemeConfig;
    }
  ): Promise<void> {
    const updateData: Partial<schema.NewTheme> = {
      updatedAt: new Date()
    };

    if (updates.name !== undefined) {
      updateData.name = updates.name;
    }

    if (updates.config !== undefined) {
      updateData.config = updates.config as unknown as Record<string, unknown>;
    }

    await this.db.update(schema.themes).set(updateData).where(eq(schema.themes.id, id)).run();
  }

  async delete(id: string): Promise<void> {
    const theme = await this.getById(id);
    if (!theme) {
      throw new Error(`Theme ${id} not found`);
    }

    await this.db.delete(schema.themes).where(eq(schema.themes.id, id)).run();
  }
}
