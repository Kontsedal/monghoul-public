import { describe, expect, it } from 'bun:test';
import { ExportService } from '@sidecar/dataTransfer/export/exportService';

/**
 * The in-process copy's stop. In a duplication the lease close also ends a stopped copy, so the
 * integration cases cannot tell whether the copy itself hears the signal. With fake clients nothing
 * closes but the copy: a stop must end it at the next batch and close its cursor.
 */

function fakes(documents: number) {
  const inserted: unknown[] = [];
  const cursor = {
    closed: false,
    limit: () => cursor,
    batchSize: () => cursor,
    close: async () => {
      cursor.closed = true;
    },
    async *[Symbol.asyncIterator]() {
      for (let n = 0; n < documents && !cursor.closed; n++) yield { n };
    }
  };
  const source = {
    db: () => ({
      listCollections: () => ({ next: async () => ({ options: {} }) }),
      collection: () => ({ countDocuments: async () => documents, find: () => cursor })
    })
  };
  let onInsert = () => {};
  const target = {
    db: () => ({
      createCollection: async () => {},
      collection: () => ({
        insertMany: async (batch: unknown[]) => {
          inserted.push(...batch);
          onInsert();
          return { insertedCount: batch.length };
        }
      })
    })
  };
  return {
    source: source as never,
    target: target as never,
    cursor,
    inserted,
    setOnInsert: (run: () => void) => {
      onInsert = run;
    }
  };
}

describe('ExportService.exportToCollection: a stop', () => {
  it('ends the copy at the next batch and closes the cursor', async () => {
    const { source, target, cursor, inserted, setOnInsert } = fakes(5000);
    const controller = new AbortController();
    // The stop lands while the first batch writes.
    setOnInsert(() => controller.abort(new Error('Operation cancelled')));
    const result = await new ExportService().exportToCollection(
      source,
      'a',
      'from',
      target,
      'b',
      'to',
      { updateProgress: () => {} },
      'op1',
      controller.signal
    );
    expect([inserted.length, cursor.closed, result.success]).toEqual([1000, true, 1000]);
  });

  it('copies nothing for a signal that stopped before the start', async () => {
    const { source, target, cursor, inserted } = fakes(5000);
    const controller = new AbortController();
    controller.abort(new Error('Operation cancelled'));
    await new ExportService().exportToCollection(
      source,
      'a',
      'from',
      target,
      'b',
      'to',
      { updateProgress: () => {} },
      'op1',
      controller.signal
    );
    expect([inserted.length, cursor.closed]).toEqual([0, true]);
  });
});
