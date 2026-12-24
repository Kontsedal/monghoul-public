import z from 'zod';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure, router } from '../trpc';
import type { ThemesModel } from './themesModel';

export interface ThemesDeps {
  themesModel: ThemesModel;
}

export function createThemesRouter(deps: ThemesDeps) {
  const { themesModel } = deps;

  return router({
    getAll: procedure.query(() => themesModel.getAll()),

    getActiveThemeId: procedure.query(() => themesModel.getActiveThemeId()),

    getActive: procedure.query(async () => {
      const activeThemeId = await themesModel.getActiveThemeId();
      if (!activeThemeId) return null;
      return (await themesModel.getById(activeThemeId)) ?? null;
    }),

    setActive: procedure.input(z.string().nullable()).mutation(async (req) => {
      await themesModel.setActiveThemeId(req.input);
      getTelemetry().track(TelemetryEvents.THEME_CHANGED, { is_custom: req.input !== null });
      return { success: true };
    }),

    /**
     * The theme library's Undo: activate `themeId` only while `expectedActiveId` is still active
     * and `themeId` still exists. It answers with the activated theme.
     */
    setActiveIf: procedure
      .input(z.object({ themeId: z.string(), expectedActiveId: z.string() }))
      .mutation(async (req) => {
        const result = await themesModel.setActiveThemeIdIf(
          req.input.themeId,
          req.input.expectedActiveId
        );
        if (result.applied) {
          getTelemetry().track(TelemetryEvents.THEME_CHANGED, {
            is_custom: !result.theme.isBuiltIn
          });
        }
        return result;
      }),

    create: procedure
      .input(
        z.object({
          id: z.string(),
          name: z.string().min(1),
          config: z.record(z.string(), z.unknown())
        })
      )
      .mutation((req) => {
        // That a custom theme was authored. NOT its name, which the user wrote, and not its
        // colours. `theme:changed` already reports which theme is in use.
        getTelemetry().track(TelemetryEvents.THEME_CREATED);
        return themesModel.create(req.input);
      }),

    update: procedure
      .input(
        z.object({
          id: z.string(),
          name: z.string().min(1).optional(),
          config: z.record(z.string(), z.unknown()).optional()
        })
      )
      .mutation(async (req) => {
        const { id, ...updates } = req.input;
        await themesModel.update(id, updates);
        return { success: true };
      }),

    delete: procedure.input(z.string()).mutation(async (req) => {
      await themesModel.delete(req.input);
      return { success: true };
    })
  });
}
