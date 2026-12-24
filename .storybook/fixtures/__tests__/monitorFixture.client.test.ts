import { describe, expect, it } from 'vitest';
import { movingServerStatus } from '..';

/**
 * The cluster monitor's fixture, tested because a screenshot cannot test it.
 *
 * The tab derives every sparkline and every per-second rate from the difference between
 * successive `collectedAt` samples. A fixture that returns one frozen snapshot leaves all of them
 * permanently invisible — which is what shipped, and what made the monitor read as a grid of
 * instantaneous scalars in the interface review.
 *
 * The first fix advanced three counters by a FIXED amount per tick. That made sparklines exist and
 * not worth looking at: a constant increment is a constant rate, so every rate spark drew a dead
 * flat dash, and the subsystems it did not touch kept theirs flat with their rates reading a
 * literal `0`. Both failures look plausible in a screenshot — a flat line is a line — so the
 * guard has to be arithmetic on the samples rather than a picture.
 */
const samples = (n: number) => {
  const next = movingServerStatus();
  return Array.from({ length: n }, () => next());
};

/** Successive differences of one counter across the samples. */
const deltas = (values: number[]) => values.slice(1).map((v, i) => v - values[i]!);

describe('movingServerStatus — the clock', () => {
  it('advances collectedAt on every read, so nothing is deduped away', () => {
    const times = samples(5).map((s) => Date.parse(s.collectedAt));

    expect(new Set(times).size).toBe(5);
    // Strictly increasing: the controller's history guard is `ts > last`, so a sample that goes
    // backwards is dropped and the history silently stops growing.
    for (const d of deltas(times)) expect(d).toBeGreaterThan(0);
  });

  it('reports localTime and collectedAt as the same instant', () => {
    for (const s of samples(3)) expect(s.localTime).toBe(s.collectedAt);
  });
});

describe('movingServerStatus — cumulative counters', () => {
  const CUMULATIVE: Array<
    [string, (s: ReturnType<ReturnType<typeof movingServerStatus>>) => number]
  > = [
    ['opcounters.query', (s) => s.opcounters.query],
    ['opcounters.insert', (s) => s.opcounters.insert],
    ['opcounters.update', (s) => s.opcounters.update],
    ['opcounters.delete', (s) => s.opcounters.delete],
    ['opcounters.getmore', (s) => s.opcounters.getmore],
    ['opcounters.command', (s) => s.opcounters.command],
    ['connections.totalCreated', (s) => s.connections.totalCreated],
    ['network.bytesIn', (s) => s.network.bytesIn],
    ['network.bytesOut', (s) => s.network.bytesOut],
    ['network.numRequests', (s) => s.network.numRequests],
    ['wiredTiger.pagesRead', (s) => s.wiredTiger.pagesRead],
    ['wiredTiger.pagesWritten', (s) => s.wiredTiger.pagesWritten],
    ['wiredTiger.evictedUnmodified', (s) => s.wiredTiger.evictedUnmodified],
    ['wiredTiger.evictedModified', (s) => s.wiredTiger.evictedModified],
    // Added after the redesign's first screenshot: these two were still frozen, which hid Scan
    // Efficiency's headline row completely (it is gated on `rates.docsReturned > 0`).
    ['documentMetrics.returned', (s) => s.documentMetrics.returned],
    ['documentMetrics.inserted', (s) => s.documentMetrics.inserted],
    ['documentMetrics.updated', (s) => s.documentMetrics.updated],
    ['documentMetrics.deleted', (s) => s.documentMetrics.deleted],
    ['queryExecutor.scanned', (s) => s.queryExecutor.scanned],
    ['queryExecutor.scannedObjects', (s) => s.queryExecutor.scannedObjects]
  ];

  /**
   * Monotonic, because `computeRate` divides a difference by elapsed time: a counter that goes
   * backwards produces a NEGATIVE rate, which the grid renders without complaint.
   */
  it.each(CUMULATIVE)('%s only ever increases', (_name, read) => {
    for (const d of deltas(samples(6).map(read))) expect(d).toBeGreaterThan(0);
  });

  /**
   * And the increments DIFFER, which is the whole difference between a sparkline and a dash. Two
   * distinct deltas would technically pass, so this asks for three — enough that a line has a
   * bend in it rather than a single corner.
   */
  it.each(CUMULATIVE)('%s varies its rate rather than growing linearly', (_name, read) => {
    const d = deltas(samples(8).map(read));
    expect(new Set(d).size).toBeGreaterThanOrEqual(3);
  });
});

describe('movingServerStatus — bounded values', () => {
  const BOUNDED: Array<
    [string, (s: ReturnType<ReturnType<typeof movingServerStatus>>) => number, number, number]
  > = [
    ['connections.current', (s) => s.connections.current, 1, 51_200],
    ['memory.resident', (s) => s.memory.resident, 1, 64_000],
    ['memory.virtual', (s) => s.memory.virtual, 1, 64_000],
    ['wiredTiger.cacheUsed', (s) => s.wiredTiger.cacheUsed, 1, 3_221_225_472],
    ['wiredTiger.dirtyBytes', (s) => s.wiredTiger.dirtyBytes, 0, 3_221_225_472],
    ['wiredTiger.readTicketsAvailable', (s) => s.wiredTiger.readTicketsAvailable, 0, 128],
    ['wiredTiger.writeTicketsAvailable', (s) => s.wiredTiger.writeTicketsAvailable, 0, 128],
    ['globalLock.currentQueue.readers', (s) => s.globalLock.currentQueue.readers, 0, 64],
    ['globalLock.activeClients.readers', (s) => s.globalLock.activeClients.readers, 1, 256]
  ];

  /** These oscillate instead of growing — a monotonically rising cache is not a thing. */
  it.each(BOUNDED)('%s moves', (_name, read) => {
    expect(new Set(samples(8).map(read)).size).toBeGreaterThanOrEqual(3);
  });

  it.each(BOUNDED)('%s stays inside its real range', (_name, read, min, max) => {
    for (const v of samples(10).map(read)) {
      expect(v).toBeGreaterThanOrEqual(min);
      expect(v).toBeLessThanOrEqual(max);
    }
  });

  /** A queue's total has to be the sum it claims, or the health strip contradicts the card. */
  it('keeps the lock queue and client totals consistent with their parts', () => {
    for (const s of samples(6)) {
      const q = s.globalLock.currentQueue;
      const c = s.globalLock.activeClients;
      expect(q.total).toBe(q.readers + q.writers);
      expect(c.total).toBe(c.readers + c.writers);
    }
  });
});

describe('movingServerStatus — the derived ratio', () => {
  /**
   * Scan Efficiency's lead row is `docsScanned / docsReturned`, and it renders only when
   * `docsReturned > 0`. A fixture that leaves `documentMetrics` frozen therefore hides the row
   * the card was promoted for — which is exactly what the first screenshot of the redesign
   * showed, and what nothing here would have caught.
   */
  it('keeps documents returned growing, so the scan-to-return row can render', () => {
    for (const d of deltas(samples(6).map((s) => s.documentMetrics.returned))) {
      expect(d).toBeGreaterThan(0);
    }
  });

  it('scans far more than it returns, so the ratio is worth showing', () => {
    const s = samples(6);
    const scanned = deltas(s.map((x) => x.queryExecutor.scannedObjects));
    const returned = deltas(s.map((x) => x.documentMetrics.returned));
    scanned.forEach((v, i) => {
      expect(v / returned[i]!).toBeGreaterThan(10);
    });
  });
});

describe('movingServerStatus — determinism', () => {
  /**
   * A screenshot catalog needs the same story to shoot the same picture. The walk is seeded off
   * the tick alone, so two independent generators agree read for read — no `Date.now()`, no
   * `Math.random()`.
   */
  it('two generators produce identical series', () => {
    const a = samples(6);
    const b = samples(6);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
