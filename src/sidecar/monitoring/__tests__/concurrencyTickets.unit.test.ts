import { describe, expect, test } from 'bun:test';
import { readConcurrencyTickets } from '@sidecar/monitoring/concurrencyTickets';

/**
 * These guard a wrong number, not a crash: every field was populated and every type checked, yet
 * the tab rendered a confident `0 / 128 free` in red on servers where the truth was `128 / 128`.
 */
describe('readConcurrencyTickets', () => {
  test('reads MongoDB 7.0+ tickets from queues.execution', () => {
    const status = {
      queues: {
        execution: {
          read: { out: 0, available: 128, totalTickets: 128 },
          write: { out: 2, available: 126, totalTickets: 128 }
        }
      }
    };
    expect(readConcurrencyTickets(status)).toEqual({
      readAvailable: 128,
      readTotal: 128,
      writeAvailable: 126,
      writeTotal: 128
    });
  });

  test('reads pre-7.0 tickets from wiredTiger.concurrentTransactions', () => {
    const status = {
      wiredTiger: {
        concurrentTransactions: {
          read: { available: 104, totalTickets: 128 },
          write: { available: 127, totalTickets: 128 }
        }
      }
    };
    expect(readConcurrencyTickets(status)).toEqual({
      readAvailable: 104,
      readTotal: 128,
      writeAvailable: 127,
      writeTotal: 128
    });
  });

  test('prefers the new path when a server reports both', () => {
    const status = {
      queues: { execution: { read: { available: 1, totalTickets: 10 } } },
      wiredTiger: { concurrentTransactions: { read: { available: 99, totalTickets: 128 } } }
    };
    expect(readConcurrencyTickets(status).readAvailable).toBe(1);
    expect(readConcurrencyTickets(status).readTotal).toBe(10);
  });

  /**
   * A server that reports tickets nowhere must produce a total of 0, which is the signal the card
   * uses to omit the section. `available: 0, total: 128` would not mean "unknown". It would mean
   * "every ticket is taken", the worst reading the gauge has.
   */
  test('a server that reports no tickets gets zero totals, not a full-alarm 128', () => {
    expect(readConcurrencyTickets({ wiredTiger: { cache: {} } })).toEqual({
      readAvailable: 0,
      readTotal: 0,
      writeAvailable: 0,
      writeTotal: 0
    });
  });

  test('survives a half-populated section without inventing the missing side', () => {
    const status = { queues: { execution: { read: { available: 128, totalTickets: 128 } } } };
    expect(readConcurrencyTickets(status)).toEqual({
      readAvailable: 128,
      readTotal: 128,
      writeAvailable: 0,
      writeTotal: 0
    });
  });
});
