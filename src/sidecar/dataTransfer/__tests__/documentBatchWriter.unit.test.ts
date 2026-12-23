import { describe, expect, it } from 'bun:test';
import { BatchStoppedError, writeDocumentBatch } from '@sidecar/dataTransfer/documentBatchWriter';
import { rejection } from '@tests/helpers/rejection';
import type { Document } from 'mongodb';

const bulkError = (message: string, fields: object) =>
  Object.assign(new Error(message), { name: 'MongoBulkWriteError' }, fields);

const batchOf = (count: number): Document[] => Array.from({ length: count }, (_, n) => ({ n }));

describe('writeDocumentBatch', () => {
  it('counts refused documents apart from duplicates, from an array or a bare error', async () => {
    const refused = (writeErrors: unknown) =>
      writeDocumentBatch(batchOf(5), async () => {
        throw bulkError('refused', { writeErrors });
      });
    expect(
      await refused([
        { index: 0, code: 11000, errmsg: 'duplicate' },
        { index: 3, code: 121, errmsg: 'validation' }
      ])
    ).toEqual({
      written: 3,
      duplicates: [{ index: 0, error: 'duplicate' }],
      failures: [{ index: 3, error: 'validation' }]
    });
    expect((await refused({ index: 2, code: 121 })).written).toBe(4);
  });

  it('throws for a batch the server did not take, with what it confirmed', async () => {
    const error = await rejection(
      writeDocumentBatch(batchOf(5), async () => {
        throw bulkError('connection closed', { writeErrors: [], result: { insertedCount: 2 } });
      })
    );
    expect(error).toBeInstanceOf(BatchStoppedError);
    expect(error).toMatchObject({ message: 'connection closed', written: 2 });
  });

  /** The driver refuses such a document before it sends anything of the batch. */
  const refusingLocally = (bad: number, sent: number[]) => async (documents: Document[]) => {
    if (documents.some((document) => document['n'] === bad)) {
      throw Object.assign(new Error('Document is larger than the maximum size'), {
        name: 'MongoInvalidArgumentError'
      });
    }
    sent.push(...documents.map((document) => document['n'] as number));
  };

  it('writes every document but the one the driver cannot send', async () => {
    const sent: number[] = [];
    const outcome = await writeDocumentBatch(batchOf(1000), refusingLocally(700, sent));
    expect(outcome).toEqual({
      written: 999,
      duplicates: [],
      failures: [{ index: 700, error: 'Document is larger than the maximum size' }]
    });
    expect(sent).toEqual(batchOf(1000).flatMap(({ n }) => (n === 700 ? [] : [n as number])));
  });

  it('sends no document after a refused one in an ordered write', async () => {
    const sent: number[] = [];
    const outcome = await writeDocumentBatch(batchOf(8), refusingLocally(5, sent), true);
    expect([outcome.written, outcome.failures[0]?.index, sent]).toEqual([5, 5, [0, 1, 2, 3, 4]]);
  });

  it('counts the first half when the connection is lost in the second', async () => {
    let calls = 0;
    const error = await rejection(
      writeDocumentBatch(batchOf(4), async (documents) => {
        calls++;
        if (documents.length === 4) throw new RangeError('too large');
        if (calls === 3) throw bulkError('connection closed', { writeErrors: [] });
      })
    );
    expect(error).toMatchObject({ message: 'connection closed', written: 2 });
  });
});
