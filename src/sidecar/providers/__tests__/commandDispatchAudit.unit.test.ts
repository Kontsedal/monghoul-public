import { describe, expect, it } from 'bun:test';
import { createCommandProviderTable } from '@sidecar/providers/command/commandProviderTable';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { readSource, readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The command run path asks the command provider table, never a provider ID, as the SQL run path
 * does: the table, the review store and its builders, the logs and the
 * MCP trail. Redis's ID is named only where it is the subject: the request type
 * (`commandRequest.ts`), the redaction record (`commandRedaction.ts`) and Redis's adapter
 * (`redisCommandAdapter.ts`), which the table takes by a function, so the table names no ID.
 */

const RUN_PATH = [
  'src/sidecar/providers/command/commandProviders.ts',
  'src/sidecar/providers/command/commandProviderTable.ts',
  'src/sidecar/providers/command/commandRedaction.ts',
  'src/sidecar/providers/writes/writeReviews.ts',
  'src/sidecar/query/providerWriteReview.ts',
  'src/sidecar/operations/operationLogsService.ts',
  'src/sidecar/mcp/activity/mcpArgsSummary.ts'
];

const NAMES_REDIS = /REDIS_PROVIDER_ID|'redis'/;

/** The lines of a file that name Redis's ID in code: a comment does not count, a string does. */
const namingLinesOf = (file: SourceFile) => {
  const code = file.code.split('\n');
  return file.text
    .split('\n')
    .map((text, index) => ({ text, line: index + 1 }))
    .filter(({ line }) => NAMES_REDIS.test(code[line - 1] ?? ''));
};
const namingLines = (name: string) => namingLinesOf(readSource(name));

describe('the command run path names no provider', () => {
  it('tests no provider ID in its files', () => {
    const offenders = RUN_PATH.flatMap((file) =>
      namingLines(file).map(({ line }) => `${file}:${line}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the check sees the ID in code and skips it in a comment', () => {
    const planted = sampleSource(
      'src/sidecar/x.ts',
      "// if (id === 'redis')\nconst a = id === REDIS_PROVIDER_ID;\nconst b = id === 'redis';"
    );
    expect(namingLinesOf(planted).map(({ line }) => line)).toEqual([2, 3]);
  });

  it('the request type names the engines, and only there', () => {
    expect(
      namingLines('src/shared/providers/command/commandRequest.ts').map(({ text }) => text.trim())
    ).toEqual([
      "export type CommandProviderId = 'redis' | 'kv-test';",
      "return providerId === 'redis' || providerId === KV_TEST_PROVIDER_ID;"
    ]);
  });
});

describe('no production registry holds the key-value test engine', () => {
  it('the registry and the production command table hold no kv-test', () => {
    expect(providerRegistry.ids).toEqual([
      'mongodb',
      'postgresql',
      'clickhouse',
      'sqlite',
      'redis'
    ]);
    expect(providerRegistry.choices().map((choice) => choice.id)).not.toContain('kv-test');
    expect(createCommandProviderTable({ registry: providerRegistry }).ids).toEqual(['redis']);
  });

  it('only the request type and the log request schema name the test engine', () => {
    const KV_TEST = /kv-test|KV_TEST_PROVIDER_ID/;
    const naming = readSources('src')
      .filter((file) => KV_TEST.test(file.code))
      .map((file) => file.name);
    expect(KV_TEST.test(sampleSource('src/sidecar/x.ts', "const id = 'kv-test';").code)).toBe(true);
    expect(naming.sort()).toEqual([
      'src/shared/providers/command/commandRequest.ts',
      'src/sidecar/operations/activity/activitySchema.ts'
    ]);
  });
});
