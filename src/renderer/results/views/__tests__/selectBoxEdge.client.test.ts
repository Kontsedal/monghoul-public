import { readRendererSource } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

/**
 * The table's and the tree's select boxes are checkboxes, so their edge is the control edge
 * `Checkbox` takes, not the divider. The rules are CSS, which no class test reads.
 */
const VIEWS = 'results/views';

const ruleOf = (source: string, selector: string): string => {
  const start = source.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('}', start));
};

describe('the result views draw their select boxes as controls', () => {
  it('the table checkbox and the tree select box take the control edge', () => {
    const table = ruleOf(readRendererSource(`${VIEWS}/tableView/tableView.css`), '.tv-checkbox');
    const tree = ruleOf(
      readRendererSource(`${VIEWS}/treeView/treeView.styles.ts`),
      '.tree-select-box'
    );
    for (const rule of [table, tree]) {
      expect(rule).toContain('border: 1.5px solid var(--color-border-control)');
    }
  });
});
