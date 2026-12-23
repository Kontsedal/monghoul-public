/**
 * `providerTabs.describeParameters`: the types the server gives the query
 * parameters of a draft's text. The strip asks when the user focuses it. The text comes from the
 * window, because the editor's text can be newer than the saved one; the connection, the database
 * and the schema come from the saved draft, which the window saves first. The answer names that
 * target and the profile revision, so the window takes it only for the target
 * it still has. Nothing is saved: the types never enter the request, so no digest changes. An
 * engine that names its types in the text answers `none`.
 */
import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlParameterTypesAnswer } from '@shared/providers/sql/sqlParameterTypes';
import z from 'zod';
import { requireProviderFeature } from '../../providers/providerRegistry';
import { procedure } from '../../trpc';
import { catalogError, type ProviderTabGuards } from './providerTabsShared';

const describeParametersInput = z.strictObject({
  tabId: z.string().min(1),
  text: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= SQL_SOURCE_BYTES,
      `must be at most ${SQL_SOURCE_BYTES} bytes of UTF-8`
    )
});

export function providerTabDescribeProcedures(guards: ProviderTabGuards) {
  return {
    /** A mutation, so that the text goes in the request body (the `analyzeSql` reason). */
    describeParameters: procedure
      .input(describeParametersInput)
      .mutation(async ({ input, signal }): Promise<SqlParameterTypesAnswer> => {
        const { tab, adapter } = await guards.writableTab(input.tabId);
        const target = {
          connectionId: tab.connectionId,
          database: tab.request.database,
          schema: tab.request.schema
        };
        if (!adapter?.describeParameters) {
          return { state: 'none', reason: 'engine', target: { ...target, revision: null } };
        }
        requireProviderFeature(guards.registry, tab.connectionId, adapter.providerId, 'catalog');
        try {
          const { revision, ...answer } = await adapter.describeParameters(
            { ...target, text: input.text },
            signal
          );
          return { ...answer, target: { ...target, revision } };
        } catch (error) {
          catalogError(error);
        }
      })
  };
}
