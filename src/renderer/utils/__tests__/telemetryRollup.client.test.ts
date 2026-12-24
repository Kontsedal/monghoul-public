/**
 * The interaction rollup, which exists so three high-frequency signals can be measured at all.
 *
 * A shortcut fires hundreds of times a session. One event per press is a bill rather than a
 * signal, so this accumulates and sends one event per DISTINCT action per window. The cases below
 * are about the two properties that makes that honest: the count has to survive bucketing, and
 * the action has to stay a property VALUE so a report can rank by it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: Array<{ event: string; props: Record<string, unknown> }> = [];

vi.mock('@renderer/utils/telemetry', () => ({
  trackEvent: (event: string, props: Record<string, unknown>) => {
    sent.push({ event, props });
  },
  countBucket: (count: number) => {
    if (count <= 1) return '1';
    if (count <= 5) return '2-5';
    if (count <= 20) return '6-20';
    if (count <= 100) return '21-100';
    return '>100';
  }
}));

const { flushNow, noteAutocompleteAccepted, notePaletteAction, noteShortcut, resetRollup } =
  await import('@renderer/utils/telemetryRollup');

beforeEach(() => {
  sent.length = 0;
  resetRollup();
});

describe('what the rollup sends', () => {
  it('sends one event per distinct action, not one per press', () => {
    noteShortcut('query.run');
    noteShortcut('query.run');
    noteShortcut('query.run');
    noteShortcut('tab.new');
    flushNow();

    expect(sent).toHaveLength(2);
    const actions = sent.map((e) => e.props['action']).sort();
    expect(actions).toEqual(['query.run', 'tab.new']);
  });

  /**
   * The point of the shape. `action` is a VALUE, so Mixpanel can break down by it and rank the
   * top ones. A map keyed by action would put it in a property KEY, where that does not work.
   */
  it('keeps the action a property value', () => {
    noteShortcut('query.run');
    flushNow();

    expect(sent[0]?.event).toBe('shortcut:used');
    expect(sent[0]?.props['action']).toBe('query.run');
  });

  it('buckets the count rather than sending it', () => {
    for (let i = 0; i < 7; i++) noteShortcut('query.run');
    flushNow();

    expect(sent[0]?.props['count_bucket']).toBe('6-20');
    expect(sent[0]?.props['count']).toBeUndefined();
  });

  it('keeps the three families apart', () => {
    noteShortcut('query.run');
    noteAutocompleteAccepted('field');
    notePaletteAction('tab.close');
    flushNow();

    expect(sent.map((e) => e.event).sort()).toEqual([
      'autocomplete:accepted',
      'palette:used',
      'shortcut:used'
    ]);
  });

  /** Autocomplete reports a KIND, never the text that was inserted. */
  it('sends a completion kind rather than an action', () => {
    noteAutocompleteAccepted('stage');
    flushNow();

    expect(sent[0]?.props['kind']).toBe('stage');
    expect(sent[0]?.props['action']).toBeUndefined();
  });

  /**
   * The kind is a closed set in the sidecar's schema. An unknown one folded to `other` here
   * arrives; sent as-is it would fail the schema and the whole event would be dropped.
   */
  it('folds an unknown completion kind to other', () => {
    noteAutocompleteAccepted('something-new');
    flushNow();

    expect(sent[0]?.props['kind']).toBe('other');
  });
});

describe('the window', () => {
  it('sends nothing when nothing happened', () => {
    flushNow();
    expect(sent).toEqual([]);
  });

  it('starts empty again after a flush', () => {
    noteShortcut('query.run');
    flushNow();
    sent.length = 0;

    flushNow();
    expect(sent).toEqual([]);
  });

  /**
   * A window shorter than a minute must not report zero: the sidecar's schema has a floor of 1
   * and would drop the event, losing the interaction it was called to record.
   */
  it('never reports a window of zero minutes', () => {
    noteShortcut('query.run');
    flushNow();

    expect(sent[0]?.props['window_minutes']).toBe(1);
  });

  it('drops what it holds when reset without sending', () => {
    noteShortcut('query.run');
    resetRollup();
    flushNow();

    expect(sent).toEqual([]);
  });
});
