import {
  buffersOf,
  nodeFieldsOf,
  rootFieldsOf
} from '@shared/providers/postgresql/postgresqlPlanFields';
import { describe, expect, it } from 'vitest';

/**
 * The fields of PostgreSQL's JSON plan: each node's, in PostgreSQL's own key names, and the root's
 * beside "Plan". A field the server did not give stays absent.
 */

describe('nodeFieldsOf', () => {
  it('reads the buffers, the sort, the hash, the heap and the removed rows of a node', () => {
    const fields = nodeFieldsOf({
      'Node Type': 'Hash',
      'Shared Hit Blocks': 937,
      'Shared Read Blocks': 4,
      'Shared Dirtied Blocks': 0,
      'Shared Written Blocks': 0,
      'Local Hit Blocks': 561,
      'Local Read Blocks': 0,
      'Temp Read Blocks': 0,
      'Temp Written Blocks': 404,
      'Sort Method': 'external merge',
      'Sort Space Used': 2104,
      'Sort Space Type': 'Disk',
      'Hash Buckets': 8192,
      'Original Hash Buckets': 1024,
      'Hash Batches': 16,
      'Original Hash Batches': 4,
      'Peak Memory Usage': 332,
      'Heap Fetches': 12,
      'Exact Heap Blocks': 40,
      'Lossy Heap Blocks': 3,
      'Rows Removed by Index Recheck': 7,
      'Rows Removed by Join Filter': 9,
      'Group Key': ['((v % 10))'],
      'Presorted Key': ['a'],
      'Partial Mode': 'Finalize',
      'Index Searches': 1000,
      Output: ['a.id', 'b.payload'],
      Disabled: false
    });
    expect(fields).toEqual({
      buffers: {
        sharedHit: 937,
        sharedRead: 4,
        sharedDirtied: 0,
        sharedWritten: 0,
        localHit: 561,
        localRead: 0,
        tempRead: 0,
        tempWritten: 404
      },
      sortMethod: 'external merge',
      sortSpaceUsed: 2104,
      sortSpaceType: 'Disk',
      hashBuckets: 8192,
      originalHashBuckets: 1024,
      hashBatches: 16,
      originalHashBatches: 4,
      peakMemoryUsage: 332,
      heapFetches: 12,
      exactHeapBlocks: 40,
      lossyHeapBlocks: 3,
      rowsRemovedByIndexRecheck: 7,
      rowsRemovedByJoinFilter: 9,
      groupKey: ['((v % 10))'],
      presortedKey: ['a'],
      partialMode: 'Finalize',
      indexSearches: 1000,
      output: ['a.id', 'b.payload'],
      disabled: false
    });
  });

  it("reads each worker's part, and leaves out a worker with no number", () => {
    const { workers, workersPlanned, workersLaunched } = nodeFieldsOf({
      'Workers Planned': 2,
      'Workers Launched': 1,
      Workers: [
        {
          'Worker Number': 0,
          'Actual Total Time': 4.1,
          'Actual Rows': 16_663,
          'Actual Loops': 1,
          'Sort Method': 'quicksort',
          'Sort Space Used': 631,
          'Sort Space Type': 'Memory',
          'Shared Hit Blocks': 290
        },
        { 'Actual Rows': 3 }
      ]
    });
    expect([workersPlanned, workersLaunched]).toEqual([2, 1]);
    expect(workers).toEqual([
      {
        number: 0,
        actualTotalTime: 4.1,
        actualRows: 16_663,
        actualLoops: 1,
        sortMethod: 'quicksort',
        sortSpaceUsed: 631,
        sortSpaceType: 'Memory',
        buffers: { sharedHit: 290 }
      }
    ]);
  });

  it('gives a node with no BUFFERS no buffers, and a wrong type no field', () => {
    expect(nodeFieldsOf({ 'Plan Rows': 3, 'Sort Key': 'x', 'Heap Fetches': '4' })).toEqual({
      rows: 3
    });
  });
});

describe('buffersOf', () => {
  it("adds PostgreSQL 17's shared and local I/O times, and reads 16's one time", () => {
    expect(
      buffersOf({
        'Shared I/O Read Time': 1.5,
        'Local I/O Read Time': 0.5,
        'Shared I/O Write Time': 0.25,
        'Temp I/O Read Time': 2,
        'Temp I/O Write Time': 3
      })
    ).toEqual({ ioReadTime: 2, ioWriteTime: 0.25, tempIoReadTime: 2, tempIoWriteTime: 3 });
    expect(buffersOf({ 'I/O Read Time': 4.2, 'I/O Write Time': 0 })).toEqual({
      ioReadTime: 4.2,
      ioWriteTime: 0
    });
    expect(buffersOf({})).toBeUndefined();
  });
});

describe('rootFieldsOf', () => {
  it('reads the times, the planning buffers, JIT, the triggers and the settings', () => {
    expect(
      rootFieldsOf({
        'Planning Time': 0.21,
        'Execution Time': 25.4,
        Planning: { 'Shared Hit Blocks': 10, 'Local Hit Blocks': 3 },
        JIT: {
          Functions: 29,
          Options: { Inlining: false, Optimization: false, Expressions: true, Deforming: true },
          // PostgreSQL 17 gives the generation as an object with its parts and its total.
          Timing: {
            Generation: { Deform: 0.134, Total: 0.353 },
            Inlining: 0,
            Optimization: 0.259,
            Emission: 5.583,
            Total: 6.195
          }
        },
        Triggers: [
          { 'Trigger Name': 'orders_audit', Relation: 'orders', Time: 1.25, Calls: 310 },
          { Relation: 'nameless' }
        ],
        Settings: { work_mem: '64kB', jit_above_cost: '0', bad: 3 }
      })
    ).toEqual({
      planningTime: 0.21,
      executionTime: 25.4,
      planningBuffers: { sharedHit: 10, localHit: 3 },
      jit: {
        functions: 29,
        generationMs: 0.353,
        inliningMs: 0,
        optimizationMs: 0.259,
        emissionMs: 5.583,
        totalMs: 6.195,
        options: ['Expressions', 'Deforming']
      },
      triggers: [{ name: 'orders_audit', relation: 'orders', timeMs: 1.25, calls: 310 }],
      settings: { work_mem: '64kB', jit_above_cost: '0' }
    });
  });

  it('gives a plan with none of them none, and an empty trigger list no triggers', () => {
    expect(rootFieldsOf({ Triggers: [] })).toEqual({});
    // PostgreSQL 15 gives the generation as a number.
    expect(rootFieldsOf({ JIT: { Timing: { Generation: 0.269 } } }).jit).toEqual({
      generationMs: 0.269,
      options: []
    });
  });
});
