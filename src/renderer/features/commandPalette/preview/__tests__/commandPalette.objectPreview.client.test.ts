import type {
  PaletteObject,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { SIGNATURE_CHARS } from '@renderer/features/commandPalette/items/commandPalette.cached';
import {
  coverageWords,
  objectPreview
} from '@renderer/features/commandPalette/preview/commandPalette.objectPreview';
import { buildPreview } from '@renderer/features/commandPalette/preview/commandPalette.preview';
import { formatCount } from '@renderer/utils/formatters';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * A SQL object's preview: kind, place, when it was cached, the parent's coverage, the routine's
 * arguments, what Enter does, and nothing read from anywhere.
 */

const base = (
  object: Partial<PaletteObject>,
  over: Partial<SqlObjectCandidate> = {}
): SqlObjectCandidate => ({
  id: 'object:x',
  kind: 'sqlObject',
  category: 'collection',
  connectionId: 'pg1',
  connectionName: 'Analytics',
  dbName: 'shop',
  schemaName: 'sales',
  label: 'orders',
  providerId: 'postgresql',
  object: {
    providerId: 'postgresql',
    kind: 'table',
    locator: {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'sales',
      name: 'orders'
    },
    locatorKey: 'k',
    coverage: 'complete',
    cachedAt: Date.now() - 3 * 60_000,
    availability: 'available',
    ...object
  },
  ...over
});

describe('objectPreview', () => {
  it('shows a table: kind, path, cache time, coverage, the row estimate, and what Enter runs', () => {
    const preview = objectPreview(base({ estimatedRows: 1200 }), undefined, 'Ctrl+Enter');
    expect(preview).toMatchObject({
      title: 'orders',
      badge: 'table',
      subtitle: 'Analytics › shop › sales › orders'
    });
    expect(preview.stats).toEqual([{ label: 'Rows (estimate)', value: formatCount(1200) }]);
    expect(preview.sections?.[0]?.label).toBe('Cache');
    expect(preview.sections?.[0]?.lines[0]).toMatch(/^Cached /);
    expect(preview.sections?.[0]?.lines[1]).toBe('The cached list of this schema is complete.');
    // Browse runs its SELECT once, so the footnote must not say that nothing runs.
    expect(preview.footnote).toBe(
      'Enter opens Browse, which runs its SELECT once. Ctrl+Enter opens a SELECT draft that does not run.'
    );
    expect(preview.code).toBeUndefined();
  });

  it("shows a routine's arguments, cut long, and says its details read the server and nothing runs", () => {
    const long = 'integer, '.repeat(400);
    const routine = {
      version: 1 as const,
      providerId: 'postgresql' as const,
      kind: 'function' as const,
      database: 'shop',
      schema: 'sales',
      name: 'total',
      inputTypes: []
    };
    const preview = objectPreview(
      base({ kind: 'function', signature: long, locator: routine }, { label: 'total(integer)' }),
      undefined,
      'Ctrl+Enter'
    );
    expect(preview.badge).toBe('function');
    expect(preview.sections?.[0]?.label).toBe('Arguments');
    expect(preview.sections?.[0]?.lines[0]).toHaveLength(SIGNATURE_CHARS + 1);
    expect(preview.footnote).toBe(
      "Enter opens the function's details, which read the server's catalog. Nothing runs."
    );
    expect(
      objectPreview(base({ kind: 'procedure', signature: '' }), undefined, '').sections?.[0]
    ).toEqual({ label: 'Arguments', lines: ['None'] });
  });

  it('names each coverage state by its parent, and a pin with no cached row', () => {
    expect(coverageWords('partial', 'database')).toBe(
      'A listing of this database has not finished. The cache may hold only part of it.'
    );
    expect(coverageWords('stale', 'file')).toBe(
      'The cached list of this file may be out of date. Refresh it in the sidebar.'
    );
    const pinned = objectPreview(base({ coverage: 'never', cachedAt: null }), undefined, '');
    // The pin's parent may be listed, so the words speak of the row only.
    expect(pinned.sections?.[0]?.lines).toEqual([
      'The cache holds no row of this table. The row comes from a pin.'
    ]);
  });

  it('names the kinds of the parent no listing covered', () => {
    // Show all object types: the tables of `sales` were listed, its functions and types never.
    const never = objectPreview(
      base({ coverage: 'never', missing: ['type', 'function'] }),
      undefined,
      ''
    );
    expect(never.sections?.[0]?.lines.slice(1)).toEqual([
      'The functions and types of this schema were not listed.'
    ]);
    const partial = objectPreview(
      base({ coverage: 'partial', missing: ['sequence'] }),
      undefined,
      ''
    );
    expect(partial.sections?.[0]?.lines.slice(1)).toEqual([
      'A listing of this schema has not finished. The cache may hold only part of it.',
      'The sequences of this schema were not listed.'
    ]);
  });

  it('does not call a cached row a pin when its parent has no coverage entry', () => {
    const cut = objectPreview(base({ coverage: 'never' }), undefined, '');
    expect(cut.sections?.[0]?.lines[1]).toBe(
      'The cache does not say how much of this schema was listed.'
    );
  });

  it('says a pinned object that is gone is unavailable, and that Enter does nothing', () => {
    const preview = objectPreview(base({ availability: 'unavailable' }), undefined, '');
    expect(preview.description).toBe(
      'Resource unavailable. A listing did not find this pinned object.'
    );
    expect(preview.footnote).toBe('Enter does nothing. Copy gives its name.');
  });

  it('is what buildPreview gives an object row, with no catalog read', () => {
    const row = base({});
    const preview = buildPreview(row, [], { resources: [] }, () => '', 'Ctrl+Enter');
    expect(preview).toEqual(objectPreview(row, undefined, 'Ctrl+Enter'));
  });

  it('imports no editor and no client: the pane never loads Monaco or fetches', () => {
    // Every import form counts, a dynamic `import()` too; a comment does not.
    const heavy = (file: SourceFile) =>
      file.imports
        .map((each) => each.specifier)
        .filter((specifier) => /monaco|@renderer\/client|trpc|queries\//i.test(specifier));
    const file = readRendererFile(
      'features/commandPalette/preview/commandPalette.objectPreview.ts'
    );
    expect(file.imports.length).toBeGreaterThan(0);
    expect(heavy(file)).toEqual([]);
    const planted = sampleSource(
      'src/renderer/x.ts',
      "// import * as monaco from 'monaco-editor';\nconst m = await import('monaco-editor');"
    );
    expect(heavy(planted)).toEqual(['monaco-editor']);
  });
});
