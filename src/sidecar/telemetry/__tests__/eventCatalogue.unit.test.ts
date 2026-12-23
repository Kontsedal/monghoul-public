/**
 * Guards on the event catalogue, which matter more as it grows. At this size the mistakes are
 * clerical: two constants with the same string, a name that breaks the `area:action` convention
 * every dashboard groups by, or a stray capital that makes `Query:Executed` a second series beside
 * `query:executed`. None of them fails a typecheck or a run. They fail quietly, later, in a report.
 */
import { describe, expect, it } from 'bun:test';
import { TelemetryEvents } from '@sidecar/telemetry';

const names = Object.values(TelemetryEvents);
const keys = Object.keys(TelemetryEvents);

describe('the event catalogue', () => {
  /**
   * Two constants sharing a string is the worst case: both call sites keep working, and the two
   * meanings land in one series that can never be separated again.
   */
  it('has no duplicate event names', () => {
    const seen = new Map<string, string[]>();
    for (const key of keys) {
      const value = TelemetryEvents[key as keyof typeof TelemetryEvents];
      seen.set(value, [...(seen.get(value) ?? []), key]);
    }
    const collisions = [...seen.entries()].filter(([, owners]) => owners.length > 1);
    expect(collisions).toEqual([]);
  });

  it('names every event area:action in lower case', () => {
    const wrong = names.filter((name) => !/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/.test(name));
    expect(wrong).toEqual([]);
  });

  /** A constant whose key does not match its value sends the wrong event name. */
  it('derives every key from its value', () => {
    const mismatched = keys.filter((key) => {
      const value = TelemetryEvents[key as keyof typeof TelemetryEvents];
      const expected = value.replace(':', '_').toUpperCase();
      return key !== expected;
    });
    expect(mismatched).toEqual([]);
  });

  /** A sanity floor: it fails if a merge drops half the catalogue rather than one name. */
  it('carries the whole catalogue', () => {
    expect(names.length).toBeGreaterThanOrEqual(40);
  });
});
