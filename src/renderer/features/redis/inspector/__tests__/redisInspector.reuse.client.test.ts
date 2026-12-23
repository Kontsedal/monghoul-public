import { readSource, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * The inspector reuses the app's own views: a table draws in the result grid with its pager, a
 * string in the Hex view and the tab control, a document in the nested tree of the SQL JSON panel,
 * and a note in the result strip. No file draws a table of its own, so no Redis view is a lookalike
 * of one the other engines use.
 */

const DIR = 'src/renderer/features/redis';
const FILES = [
  'inspector/redisKeyInspector.tsx',
  'values/redisStringValue.tsx',
  'values/redisTableValue.tsx',
  'values/redisJsonValue.tsx',
  'values/redisStreamValue.tsx',
  'values/redisOtherValue.tsx',
  'values/redisValueText.tsx',
  'inspector/redisTtlValue.tsx',
  'inspector/redisInspectorHead.tsx',
  'inspector/redisFactLine.tsx',
  'inspector/redisBand.tsx',
  'values/redisValueToolbar.tsx',
  'values/redisCopyMenu.tsx',
  'values/redisValueFooter.tsx',
  'inspector/redisEditBar.tsx',
  'keyActions/redisKeyForms.tsx'
];
const parsed = (file: string) => readSource(`${DIR}/${file}`);

/** The value names a file imports. */
const imports = (file: string) => parsed(file).imports.flatMap((each) => each.names);

/** The native table parts and controls a file draws, and the grid roles it sets. */
function ownDrawing(file: SourceFile): string[] {
  const found: string[] = [];
  for (const node of file.nodes()) {
    const name = node.name?.name;
    if (
      node.type === 'JSXOpeningElement' &&
      /^(table|thead|tbody|tr|td|th|button|select|input)$/.test(name)
    ) {
      found.push(`<${name}>`);
    }
    if (
      node.type === 'JSXAttribute' &&
      name === 'role' &&
      /^(grid|row|gridcell|columnheader|table)$/.test(String(node.value?.value))
    ) {
      found.push(`role=${node.value.value}`);
    }
  }
  return found;
}

describe('the inspector views', () => {
  it('draw with the shared grid, pager, Hex view, tree, tab control and result strip', () => {
    expect(imports('values/redisTableValue.tsx')).toEqual(
      expect.arrayContaining(['TabularGrid', 'ProviderPagination', 'ResultStrip'])
    );
    expect(imports('values/redisStringValue.tsx')).toEqual(
      expect.arrayContaining(['HexView', 'SegmentedGroup', 'NestedDataViewer', 'ResultStrip'])
    );
    expect(imports('values/redisJsonValue.tsx')).toEqual(
      expect.arrayContaining(['NestedDataViewer', 'SegmentedGroup', 'RedisTableValue'])
    );
    expect(imports('values/redisStreamValue.tsx')).toEqual(
      expect.arrayContaining(['NestedDataViewer', 'SegmentedGroup', 'RedisTableValue'])
    );
    // The band's rows are the SQL result's strips.
    expect(imports('inspector/redisBand.tsx')).toEqual(expect.arrayContaining(['ResultStrip']));
  });

  it('hold no table, header row or native control of their own', () => {
    for (const file of FILES)
      expect({ file, own: ownDrawing(parsed(file)) }).toEqual({ file, own: [] });
  });

  it('the check catches a native table, a button and a grid role, and skips a component', () => {
    const planted = sampleSource(
      `${DIR}/x.tsx`,
      "const a = <table><tr><td /></tr></table>;\nconst b = <button />;\nconst c = <div role='row' />;\nconst d = <Button />;"
    );
    expect(ownDrawing(planted)).toEqual(['<table>', '<tr>', '<td>', '<button>', 'role=row']);
  });
});
