/**
 * The clamp that stops an import reporting success before its last batch is written.
 *
 * `OperationsModel.updateProgress(id, 100)` does not record a percentage, it settles the
 * operation: the status becomes `completed`, the task's `onSuccess` events broadcast, and
 * `operation:settled` goes out. Every import loop derives its percentage from a stream
 * `fraction()`, and every reader buffers ahead, so that fraction reaches 1 while parsed documents
 * are still queued. A report of 100 from inside the loop would say "finished" with the tail batch
 * unwritten.
 *
 * These two describes are the two halves of the argument. The first is what makes 100 dangerous.
 * The second is what stops a derived number ever reaching it.
 */

import { describe, expect, it, mock } from 'bun:test';
import { inProgressPercent, MAX_IN_PROGRESS_PERCENT } from '@sidecar/dataTransfer/import/progress';
import { OperationsModel } from '@sidecar/operations/operationsModel';

describe('why 100 is reserved for the end', () => {
  const running = () => {
    const model = new OperationsModel();
    model.register(
      'op-1',
      mock(() => {}),
      { kind: 'import', title: 'Import', progressDescription: 'Starting', determinate: true }
    );
    return model;
  };

  it('settles the operation the moment progress reads 100', () => {
    const model = running();
    model.updateProgress('op-1', 100, 'Imported 2,000 documents');
    expect(model.getAll()[0]!.status).toBe('completed');
  });

  it('leaves it running at the highest number an in-loop report can carry', () => {
    const model = running();
    model.updateProgress('op-1', MAX_IN_PROGRESS_PERCENT, 'Imported 2,000 documents');

    const task = model.getAll()[0]!;
    expect(task.status).toBe('running');
    expect(task.progress).toBe(MAX_IN_PROGRESS_PERCENT);
  });
});

describe('inProgressPercent', () => {
  it('never returns a settling value, whatever the fraction says', () => {
    // The read-ahead case: the file is fully consumed, documents are still queued.
    expect(inProgressPercent(10 + 1 * 90)).toBe(99);
    expect(inProgressPercent(20 + 1 * 80)).toBe(99);
    expect(inProgressPercent(100)).toBe(99);
    expect(inProgressPercent(1000)).toBe(99);
  });

  it('passes an honest mid-run percentage through, floored', () => {
    expect(inProgressPercent(10 + 0.5 * 90)).toBe(55);
    expect(inProgressPercent(55.9)).toBe(55);
    expect(inProgressPercent(99)).toBe(99);
    expect(inProgressPercent(0)).toBe(0);
  });

  it('reports the start rather than a negative or a NaN', () => {
    // `fraction()` divides by a size that can be 0 for an empty or unstattable file.
    expect(inProgressPercent(Number.NaN)).toBe(0);
    expect(inProgressPercent(Number.POSITIVE_INFINITY)).toBe(99);
    expect(inProgressPercent(-5)).toBe(0);
  });
});
