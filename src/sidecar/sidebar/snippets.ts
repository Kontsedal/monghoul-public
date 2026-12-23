import z from 'zod';
import { procedure, router } from '../trpc';
import type { SnippetsModel } from './snippetsModel';

export interface SnippetsDeps {
  snippetsModel: SnippetsModel;
}

export function createSnippetsRouter(deps: SnippetsDeps) {
  const { snippetsModel } = deps;

  return router({
    getAll: procedure.query(() => snippetsModel.getAll()),

    add: procedure
      .input(
        z.object({
          name: z.string().min(1).max(200),
          description: z.string().max(500).default(''),
          code: z.string().min(1),
          isDefaultQuery: z.boolean().optional()
        })
      )
      .mutation((req) => snippetsModel.add(req.input)),

    update: procedure
      .input(
        z.object({
          id: z.string(),
          name: z.string().min(1).max(200).optional(),
          description: z.string().max(500).optional(),
          code: z.string().min(1).optional(),
          isDefaultQuery: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        const { id, ...updates } = req.input;
        await snippetsModel.update(id, updates);
        return { success: true };
      }),

    remove: procedure.input(z.string()).mutation(async (req) => {
      await snippetsModel.remove(req.input);
      return { success: true };
    }),

    reorder: procedure.input(z.object({ ids: z.array(z.string()) })).mutation(async (req) => {
      await snippetsModel.reorder(req.input.ids);
      return { success: true };
    }),

    resetToDefaults: procedure.mutation(async () => {
      await snippetsModel.resetToDefaults();
      return { success: true };
    })
  });
}
