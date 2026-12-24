import { expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { queuedBytes, waitForSheetQueue } from '@sidecar/dataTransfer/export/sqlRowWriters';
import ExcelJS from 'exceljs';

/**
 * The Excel export's wait on the real ExcelJS writer: the sheet's zip entry is a `readable-stream`
 * 2.x PassThrough with no `writableLength`, so the wait reads its state's length. Into a slow
 * destination the queue then stays near the limit; reading `writableLength` alone would let it
 * grow without bound and the wait would never run.
 */

it('a write into a slow file waits, and the zip entry never holds far past the limit', async () => {
  const slow = new Writable({
    highWaterMark: 16 * 1024,
    write(_chunk, _encoding, done) {
      setTimeout(done, 5);
    }
  });
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: slow, useStyles: true });
  const sheet = workbook.addWorksheet('Sheet1');
  const limit = 1024 * 1024;
  let waits = 0;
  let largest = 0;
  for (let n = 0; n < 6; n++) {
    // About 1 MiB of rows that do not compress: a batch of the export.
    for (let i = 0; i < 350; i++)
      sheet.addRow([String(i), randomBytes(2000).toString('base64')]).commit();
    await new Promise((resolve) => setTimeout(resolve, 1));
    waits += await waitForSheetQueue(sheet, limit, () => {});
    const pipes = ((sheet as unknown as { stream?: { pipes?: unknown[] } }).stream?.pipes ??
      []) as Parameters<typeof queuedBytes>[0][];
    expect(pipes.length).toBeGreaterThan(0);
    for (const pipe of pipes) largest = Math.max(largest, queuedBytes(pipe));
  }
  slow.destroy();
  // The wait ran, and after each wait the entry held no more than the limit.
  expect(waits).toBeGreaterThan(0);
  expect(largest).toBeLessThanOrEqual(limit);
  // The read sees the zip library's queue: a PassThrough of readable-stream 2.x has no getter.
  expect(queuedBytes({ _writableState: { length: 5 } })).toBe(5);
  expect(queuedBytes({ writableLength: 7, _writableState: { length: 5 } })).toBe(7);
}, 60_000);
