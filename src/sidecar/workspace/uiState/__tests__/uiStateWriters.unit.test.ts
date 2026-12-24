import { describe, expect, it } from 'bun:test';
import { createCallerFactory } from '@sidecar/trpc';
import type { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { createUIStateRouter } from '@sidecar/workspace/workspace';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The `ui_state` writes go through `UIStateModel`. The routes call the model, only the model and
 * the composition root (`app.ts`, which builds it) name the repository, and only the repository's
 * file writes the table. The migration stages are out of scope: each one reshapes a landed store
 * one time, before the model exists.
 */

const STAGES = 'src/sidecar/platform/storage/stages/';
const MAIN = readSources('src/sidecar');

/**
 * A write to the table, in one of these forms:
 * - a Drizzle `insert`, `update` or `delete` whose argument ends in `uiState`
 *   (`schema.uiState`, an import of `uiState`, a dynamic import's member);
 * - the table handed to a variable or imported under another name, so it can be written by that
 *   name (`const t = schema.uiState`, `uiState as ui`);
 * - raw SQL `UPDATE`, `UPDATE OR …`, `INSERT [OR …] INTO`, `REPLACE INTO` or `DELETE FROM`
 *   `ui_state`, with `main.` and a quote or bracket allowed;
 * - the same verbs before `${schema.uiState}` in a `sql` template.
 */
const WRITE = new RegExp(
  [
    String.raw`\.(?:insert|update|delete)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?\buiState\s*\)`,
    String.raw`\b(?:const|let|var)\s+\w+\s*=\s*(?:\w+\.)?uiState\s*[;,)]`,
    String.raw`\buiState\s+as\s+\w+`,
    String.raw`\b(?:UPDATE(?:\s+OR\s+\w+)?|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|DELETE\s+FROM)\s+(?:main\.)?["\x60[]?ui_state\b`,
    String.raw`\b(?:UPDATE|INTO|FROM)\s+\$\{\s*(?:\w+\.)?uiState\s*\}`
  ].join('|'),
  'i'
);

/** A write in the code: a comment does not count, a string of raw SQL does. */
const writes = (file: SourceFile) => WRITE.test(file.code);

function writers(): string[] {
  return MAIN.filter((file) => !file.name.startsWith(STAGES) && writes(file))
    .map((file) => file.name)
    .sort();
}

/** Whether the code names the repository class: not in a comment or a string. */
const namesRepository = (file: SourceFile) => /\bUIStateRepository\b/.test(file.bare);

describe('the ui_state writes', () => {
  it('only the model and the composition root name the repository', () => {
    const naming = MAIN.filter(namesRepository)
      .map((file) => file.name)
      .sort();
    expect(naming).toEqual([
      'src/sidecar/app.ts',
      'src/sidecar/workspace/uiState/uiStateModel.ts',
      'src/sidecar/workspace/uiState/uiStateRepository.ts'
    ]);
    const planted = (text: string) => namesRepository(sampleSource('src/sidecar/x.ts', text));
    expect(planted('const repo = new UIStateRepository(db);')).toBe(true);
    expect(planted("// new UIStateRepository(db)\nconst label = 'UIStateRepository';")).toBe(false);
  });

  it('only the repository file writes the table', () => {
    expect(writers()).toEqual(['src/sidecar/workspace/uiState/uiStateRepository.ts']);
  });

  it('only the secrets migration calls the raw stamp', () => {
    // The repository defines the stamp and does not call it.
    const calling = MAIN.filter((file) => file.callsName('stampSecretKeyIn'))
      .map((file) => file.name)
      .sort();
    expect(calling).toEqual(['src/sidecar/platform/storage/secretsMigration.ts']);
    const planted = sampleSource('src/sidecar/x.ts', 'stampSecretKeyIn(sqlite, print, now);');
    expect(planted.callsName('stampSecretKeyIn')).toBe(true);
  });

  it('the write pattern finds each form of write and skips a read', () => {
    for (const write of [
      'db.insert(schema.uiState)',
      'db.update( schema.uiState )',
      'tx.delete(schema.uiState)',
      'db.update(uiState)',
      "db.update((await import('../platform/storage/schema')).uiState)",
      'const table = schema.uiState;',
      "import { uiState as ui } from '../platform/storage/schema';",
      "sqlite.exec('UPDATE OR IGNORE ui_state SET x = 1')",
      "sqlite.exec('UPDATE main.ui_state SET x = 1')",
      "sqlite.exec('DELETE FROM [ui_state]')",
      'db.run(sql`UPDATE ${schema.uiState} SET x = 1`)',
      "sqlite.query('UPDATE ui_state SET x = ?')",
      "sqlite.exec('insert or replace into ui_state (id) values (1)')",
      'sqlite.exec(\'INSERT INTO "ui_state" (id) VALUES (1)\')',
      "sqlite.exec('DELETE FROM ui_state')"
    ]) {
      expect(WRITE.test(write)).toBe(true);
    }
    for (const read of [
      'db.query.uiState.findFirst()',
      'db.select().from(schema.uiState)',
      "sqlite.query('SELECT secret_key_id FROM ui_state')",
      'db.select().from(schema.uiState).where(eq(schema.uiState.id, 1))',
      'const row = await this.db.query.uiState.findFirst();',
      'db.update(schema.uiStateHistory)'
    ]) {
      expect(WRITE.test(read)).toBe(false);
    }
    // A write in a comment is not a writer.
    expect(
      writes(sampleSource('src/sidecar/x.ts', '// db.insert(schema.uiState)\nexport {};'))
    ).toBe(false);
  });

  it('the routes write through the model', async () => {
    const called: string[] = [];
    // A model that records each method a route calls.
    const model = new Proxy(
      {},
      {
        get:
          (_target, name) =>
          (..._args: unknown[]) =>
            called.push(String(name))
      }
    ) as unknown as UIStateModel;
    const caller = createCallerFactory(createUIStateRouter({ uiStateModel: model }))({});
    await caller.updateExpandedTreeItems({ items: ['a'] });
    await caller.updateKeybindingOverrides({ set: {}, remove: [] });
    await caller.setFeatureVisibility({ visibility: { charts: true } });
    expect(called).toEqual([
      'updateExpandedTreeItems',
      'updateKeybindingOverrides',
      'setFeatureVisibility'
    ]);
  });
});
