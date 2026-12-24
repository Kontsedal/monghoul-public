import { describe, expect, it } from 'bun:test';
import { nodeFieldsOf, rootFieldsOf } from '@shared/providers/postgresql/postgresqlPlanFields';

/**
 * The plan fields of the Explain options, in PostgreSQL 18's JSON: WAL on each node (`WAL Buffers
 * Full` from 18), SERIALIZE's `Serialization` and MEMORY's planner memory under `Planning`. A field
 * the server did not give stays absent.
 */

describe('the WAL, serialization and planner memory fields', () => {
  it('reads the WAL of a node, with the buffers-full count of 18', () => {
    expect(
      nodeFieldsOf({
        'Node Type': 'Result',
        'WAL Records': 3,
        'WAL FPI': 1,
        'WAL Bytes': 812,
        'WAL Buffers Full': 0
      }).wal
    ).toEqual({ records: 3, fullPageImages: 1, bytes: 812, buffersFull: 0 });
    // PostgreSQL 15 gives no buffers-full count.
    expect(
      nodeFieldsOf({ 'Node Type': 'Result', 'WAL Records': 0, 'WAL FPI': 0, 'WAL Bytes': 0 }).wal
    ).toEqual({ records: 0, fullPageImages: 0, bytes: 0 });
    expect(nodeFieldsOf({ 'Node Type': 'Result' }).wal).toBeUndefined();
  });

  it("reads SERIALIZE's time, size, format and buffers", () => {
    expect(
      rootFieldsOf({
        Serialization: {
          Time: 0.008,
          'Output Volume': 1,
          Format: 'text',
          'Shared Hit Blocks': 2,
          'Shared Read Blocks': 0
        }
      }).serialization
    ).toEqual({
      timeMs: 0.008,
      outputKb: 1,
      format: 'text',
      buffers: { sharedHit: 2, sharedRead: 0 }
    });
  });

  it("reads MEMORY's planner memory beside the planning buffers", () => {
    const root = rootFieldsOf({
      Planning: { 'Shared Hit Blocks': 3, 'Memory Used': 6, 'Memory Allocated': 8 }
    });
    expect(root.planningMemory).toEqual({ usedKb: 6, allocatedKb: 8 });
    expect(root.planningBuffers).toEqual({ sharedHit: 3 });
    // Planning buffers alone have no memory.
    expect(rootFieldsOf({ Planning: { 'Shared Hit Blocks': 3 } }).planningMemory).toBeUndefined();
    expect(rootFieldsOf({}).serialization).toBeUndefined();
  });
});
