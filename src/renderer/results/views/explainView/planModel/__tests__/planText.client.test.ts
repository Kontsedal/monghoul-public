import {
  planAsMarkdown,
  planAsText,
  planTreeText
} from '@renderer/results/views/explainView/planModel/planText';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/** The plan's copies: plain text for a ticket, and Markdown. */

const FINDING: PlanFinding = {
  ruleId: 'pg.spill',
  type: 'warning',
  nodeId: '0',
  title: 'Sort wrote 8.8 MB to disk',
  text: 'The sort did not fit in work_mem.',
  weight: 0.9,
  actions: [{ kind: 'setting', label: 'Copy setting', sql: "SET work_mem = '32MB';" }]
};

describe('planTreeText', () => {
  it('indents each child under its parent, with the self time, the share, the rows and the estimate', () => {
    const text = planTreeText(capturedModel('pg18-sortspill'), [FINDING]);
    const [root, scan] = text.split('\n');
    expect(root).toMatch(/^Sort +self \d+\.\d ms {2}\d+% {2}rows 60,000 {2}est\. 60,000 {2}\(!\)$/);
    expect(scan).toMatch(/^ {2}-> Seq Scan on lane_b +self \d+\.\d+ ms {2}\d+% {2}rows 60,000/);
  });

  it('marks a parallel node about, a misestimate with its factor, and a node that never ran', () => {
    const text = planTreeText(capturedModel('pg18-parallel'));
    expect(text).toContain('est. 49,990 ×4,999 over');
    expect(text).toMatch(/Gather Merge +self ~/);
    expect(text).toContain('loops 3');
    const never = planTreeText(
      model(
        node('Nested Loop', { totalMs: 1, loops: 1 }, [
          node('Index Scan', { totalMs: 0, loops: 0 })
        ])
      )
    );
    expect(never.split('\n')[1]).toMatch(/-> Index Scan +never ran/);
  });

  it('an estimate shows the self cost and the estimated rows; SQLite shows the steps only', () => {
    const estimate = planTreeText(
      model(
        node('Sort', { costTotal: 20, rowsEstimated: 4 }, [
          node('Seq Scan', { costTotal: 10, rowsEstimated: 4 })
        ])
      )
    );
    expect(estimate.split('\n')[0]).toMatch(/^Sort +cost 10 {2}50% {2}est\. rows 4$/);
    const sqlite = planTreeText(
      model(node('QUERY PLAN', {}, [node('SCAN', {}, [], { relation: 'o' })]), 'sqlite')
    );
    expect(sqlite).toBe('SCAN on o');
  });
});

describe('planAsText', () => {
  it('opens with the mode and the readout, then the tree, then the findings and their statements', () => {
    const text = planAsText(capturedModel('pg18-sortspill'), [FINDING]);
    const lines = text.split('\n');
    expect(lines[0]).toBe(
      'Plan (ANALYZE · BUFFERS). The query ran in a read-only transaction to measure it.'
    );
    expect(lines[1]).toMatch(/^Execution [\d.]+ ms · Rows 60,000 · Planning [\d.]+ ms · Buffers/);
    expect(lines[2]).toBe('');
    expect(text).toContain('Findings:\n- Warning: Sort wrote 8.8 MB to disk (Sort)');
    expect(text).toContain("  Copy setting: SET work_mem = '32MB';");
  });

  it('says beside an index statement that it is a candidate, as the node panel does (look D)', () => {
    const index = {
      ...FINDING,
      ruleId: 'pg.filtered-scan',
      actions: [{ kind: 'ddl' as const, label: 'Copy index', sql: 'CREATE INDEX ON t (a);' }]
    };
    const words = "A candidate from the filter's columns. Check it on your data.";
    expect(planAsText(capturedModel('pg18-sortspill'), [index])).toContain(`  ${words}`);
    expect(planAsMarkdown(capturedModel('pg18-sortspill'), [index])).toContain(`  ${words}`);
  });
});

describe('planAsMarkdown', () => {
  it('holds the statement, the readout table, the tree in a fence and the findings', () => {
    const md = planAsMarkdown(
      capturedModel('pg18-sortspill'),
      [FINDING],
      'SELECT * FROM lane_b ORDER BY payload'
    );
    expect(md.startsWith('### Plan (ANALYZE · BUFFERS)\n\nThe query ran')).toBe(true);
    expect(md).toContain('```sql\nSELECT * FROM lane_b ORDER BY payload\n```');
    expect(md).toContain(
      '| Execution | Rows | Planning | Buffers |\n| ---: | ---: | ---: | ---: |'
    );
    expect(md).toContain('```text\nSort ');
    expect(md).toContain(
      '#### Findings\n\n- **Warning: Sort wrote 8.8 MB to disk** (Sort). The sort'
    );
    expect(md).toContain("  Copy setting:\n  ```sql\n  SET work_mem = '32MB';\n  ```");
  });

  it('leaves the statement out when it is not known, and a backtick cannot close a fence', () => {
    const md = planAsMarkdown(
      model(node('Seq Scan', { totalMs: 1, loops: 1 }, [], { relation: 'a', conditions: [] })),
      [],
      'SELECT "```" FROM a'
    );
    expect(md).toContain('````sql\nSELECT "```" FROM a\n````');
    expect(planAsMarkdown(model(node('Seq Scan')), [])).not.toContain('```sql');
    expect(planAsMarkdown(model(node('Seq Scan')), [])).not.toContain('Findings');
  });
});

describe('advice and notes in the copies', () => {
  const finding: PlanFinding = {
    ruleId: 'pg.spill',
    type: 'warning',
    nodeId: '0',
    title: 'Sort wrote to disk',
    text: 'The sort wrote 2,800 kB to disk.',
    weight: 1,
    actions: [
      { kind: 'setting', label: 'work_mem is the setting that bounds this memory' },
      {
        kind: 'ddl',
        label: 'An index',
        sql: 'CREATE INDEX ON t (id);',
        note: 'Holds when id is text.'
      }
    ]
  };

  it('hold advice with no statement as a line, and a statement with its note', () => {
    const m = capturedModel('pg18-sortspill');
    const text = planAsText(m, [finding]);
    expect(text).toContain('  work_mem is the setting that bounds this memory.');
    expect(text).toContain('  An index: CREATE INDEX ON t (id);\n  Holds when id is text.');
    const markdown = planAsMarkdown(m, [finding]);
    expect(markdown).toContain('  - work_mem is the setting that bounds this memory.');
    expect(markdown).toContain('  Holds when id is text.');
  });
});
