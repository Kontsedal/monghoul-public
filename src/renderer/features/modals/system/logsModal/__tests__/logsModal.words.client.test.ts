/** The words of a connection row: stages, phases, origin and reason, Copy summary. */

import type { ActivityRow } from '@renderer/data/queries/operationLogs';
import {
  attemptWords,
  childrenWords,
  clockTime,
  dayKey,
  dayWords,
  failedWhile,
  outcomeSentence,
  phaseTitle,
  reasonWords,
  summaryText
} from '@renderer/features/modals/system/logsModal/logsModal.words';
import { CONNECTION_STAGES } from '@shared/activity';
import { describe, expect, it } from 'vitest';

/** The step phases the sidecar stores (`ACTIVITY_PHASES` in `activitySchema.ts`). */
const PHASES = [
  'queued',
  'resolving',
  'tunnel',
  'tcp',
  'tls',
  'auth',
  'select-target',
  'connect',
  'identity',
  'executing',
  'cancelling',
  'committing',
  'cleanup'
];

function row(over: Partial<ActivityRow> = {}): ActivityRow {
  return {
    version: 1,
    logId: 'log-1',
    operationId: 'connect:c1:x',
    parentOperationId: null,
    providerId: 'postgresql',
    category: 'connection',
    action: 'open',
    origin: 'user',
    source: 'sidebar',
    connectionId: 'c1',
    targetSnapshot: { kind: 'saved', version: 1, profileId: 'c1', label: 'Orders' },
    state: 'error',
    startedAt: '2026-11-04T10:00:00.000Z',
    finishedAt: '2026-11-04T10:00:01.200Z',
    durationMs: 1200,
    summary: 'Connect to Orders',
    capture: { request: 'unavailable', response: 'unavailable' },
    ...over
  };
}

describe('logsModal.words — stages and phases', () => {
  it('has a title for every phase the sidecar stores', () => {
    // `committing` keeps its own word as the title, and that is the right word.
    for (const phase of PHASES.filter((p) => p !== 'committing')) {
      const title = phaseTitle(phase);
      expect(title).not.toBe(phase.charAt(0).toUpperCase() + phase.slice(1));
    }
    expect(phaseTitle('connect')).toBe('Connecting');
    expect(phaseTitle('committing')).toBe('Committing');
  });

  it('says "Failed while" for every stage, and "step unknown" for unknown', () => {
    for (const stage of CONNECTION_STAGES) {
      const words = failedWhile({ code: 'X', phase: stage, message: 'm' });
      expect(words).toMatch(/^Failed/);
    }
    expect(failedWhile({ code: 'X', phase: 'auth', message: 'm' })).toBe('Failed while signing in');
    expect(failedWhile({ code: 'X', phase: 'unknown', message: 'm' })).toBe('Failed, step unknown');
  });

  it('prints a word a newer sidecar sends with a capital, and does not throw', () => {
    expect(phaseTitle('handshake-v2')).toBe('Handshake-v2');
  });

  it('reads an older row`s free-text phase as no stage', () => {
    expect(failedWhile({ code: 'X', phase: 'while reading the cursor', message: 'm' })).toBe(
      undefined
    );
    expect(failedWhile(undefined)).toBe(undefined);
  });
});

describe('logsModal.words — origin, reason and children', () => {
  it('names a reconnect`s reason and number', () => {
    expect(reasonWords({ reason: 'connection-lost' })).toBe(
      'Connection lost, so Monghoul reconnected'
    );
    expect(reasonWords({})).toBe(undefined);
    expect(attemptWords({ attempt: 3 })).toBe('attempt 3');
  });

  it('counts the children, with the failed and the running', () => {
    expect(childrenWords({ total: 1, failed: 0, running: 0 })).toBe('1 attempt');
    expect(childrenWords({ total: 3, failed: 1, running: 0 })).toBe('3 attempts, 1 failed');
    expect(childrenWords({ total: 2, failed: 0, running: 1 })).toBe('2 attempts, 1 running');
    expect(childrenWords({ total: 0, failed: 0, running: 0 })).toBe(undefined);
    expect(childrenWords(undefined)).toBe(undefined);
  });
});

describe('logsModal.words — Copy summary', () => {
  it('holds the type, the state, the duration, the connection, the stage and the message', () => {
    const text = summaryText(
      row({
        error: { code: 'AUTH_FAILED', phase: 'auth', message: 'password authentication failed' }
      })
    );
    expect(text).toBe(
      [
        'Connect, error, 1.20s',
        'Connection: Orders',
        'Started: 2026-11-04T10:00:00.000Z',
        'Failed while signing in',
        'Code: AUTH_FAILED',
        'password authentication failed'
      ].join('\n')
    );
  });

  it('copies the stored message as it is and adds no secret of its own', () => {
    // The sidecar stored the message with the password hidden. The copy must equal it.
    const stored = 'password authentication failed for user "[hidden]"';
    const text = summaryText(row({ error: { code: 'AUTH', phase: 'auth', message: stored } }));
    expect(text.endsWith(stored)).toBe(true);
    expect(text).not.toContain('hunter2');
  });
});

describe('logsModal.words — the outcome, the day and the time', () => {
  const base = { category: 'transfer', action: 'import', durationMs: 8410, children: undefined };

  it('says the outcome as a sentence', () => {
    expect(outcomeSentence({ ...base, state: 'error' })).toBe('Import failed after 8.41s');
    expect(outcomeSentence({ ...base, state: 'success' })).toBe('Import succeeded in 8.41s');
    expect(outcomeSentence({ ...base, state: 'running', durationMs: null })).toBe(
      'Import is running'
    );
    expect(outcomeSentence({ ...base, state: 'cancelled', durationMs: null })).toBe(
      'Import was cancelled'
    );
  });

  it('says an attempt that still runs after the outcome of its root', () => {
    expect(
      outcomeSentence({
        category: 'query',
        action: 'execute',
        state: 'success',
        durationMs: 90,
        children: { total: 1, failed: 0, running: 1 }
      })
    ).toBe('Query succeeded in 90ms · 1 attempt still running');
  });

  it('names today and yesterday, and another day by its date', () => {
    const now = new Date(2026, 10, 6, 15, 0, 0).getTime();
    expect(dayWords(new Date(2026, 10, 6, 0, 5).toISOString(), now)).toBe('Today');
    expect(dayWords(new Date(2026, 10, 5, 23, 59).toISOString(), now)).toBe('Yesterday');
    const other = dayWords(new Date(2026, 7, 30, 12).toISOString(), now);
    expect(other).not.toBe('Today');
    expect(other).toMatch(/30/);
    expect(dayWords('not a date', now)).toBe('');
  });

  it('prints the clock time, and nothing for a time it cannot read', () => {
    expect(clockTime(new Date(2026, 10, 6, 12, 5, 30).toISOString())).toMatch(/12.05.30|0?5.05.30/);
    expect(clockTime('not a date')).toBe('');
    expect(dayKey(new Date(2026, 10, 6, 1).toISOString())).toBe(
      dayKey(new Date(2026, 10, 6, 23).toISOString())
    );
  });
});
