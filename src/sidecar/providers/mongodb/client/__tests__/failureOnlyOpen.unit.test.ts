import { afterAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { failureOnlyOpen } from '@sidecar/providers/mongodb/client/failureOnlyOpen';
import { createAttemptLog, settledWithin, stalledAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * The open of MongoDB's catalog, admin and monitoring clients: a successful open writes no row; a
 * failed one writes one `connection.open` row from the system and the background, with no host or
 * password; an abort and a missing password write none.
 */

const log = createAttemptLog('failure-only-open');
afterAll(() => log.close());
let profiles = 0;

function connection(): ConnectionData {
  return {
    id: `aux-${++profiles}`,
    name: 'Orders',
    uri: 'mongodb://orders-user:secret-pass-77@db.example.internal:27017',
    timeout: 1000,
    configRevision: 2
  };
}

const rowsOf = (connectionId: string) =>
  log
    .rowsOf('connection')
    .filter((id) => id.startsWith(`connect:${connectionId}:`))
    .map((id) => ({ ...log.activity(id), text: log.text(id) }));

describe('failureOnlyOpen', () => {
  it('a successful open writes no row', async () => {
    const profile = connection();
    expect(await failureOnlyOpen(log.attempts, profile, undefined, async () => 'client')).toBe(
      'client'
    );
    expect(rowsOf(profile.id)).toEqual([]);
  });

  it('a failed open is one error row from the background, with no host or password', async () => {
    const profile = connection();
    const refused = Object.assign(
      new Error('connect ECONNREFUSED db.example.internal:27017 as orders-user:secret-pass-77'),
      { code: 'ECONNREFUSED' }
    );
    const error = await rejection(
      failureOnlyOpen(log.attempts, profile, undefined, async () => {
        throw refused;
      })
    );
    expect(error).toBe(refused);
    const rows = rowsOf(profile.id);
    expect(rows.map((row) => [row.action, row.state, row.origin, row.source])).toEqual([
      ['open', 'error', 'system', 'background']
    ]);
    for (const secret of ['db.example.internal', 'secret-pass-77', '27017']) {
      expect(rows[0]?.text).not.toContain(secret);
    }
  });

  it('an abort and a missing password write none', async () => {
    const profile = connection();
    const stop = new AbortController();
    stop.abort(new Error('closed'));
    await rejection(
      failureOnlyOpen(log.attempts, profile, stop.signal, async () => {
        throw new Error('closed');
      })
    );
    const missing = Object.assign(new Error('A password is needed'), {
      name: 'PasswordRequiredError'
    });
    await rejection(
      failureOnlyOpen(log.attempts, profile, undefined, async () => {
        throw missing;
      })
    );
    expect(rowsOf(profile.id)).toEqual([]);
  });

  it('a failed open does not wait for its row to end', async () => {
    const refused = new Error('connect ECONNREFUSED');
    const open = failureOnlyOpen(stalledAttemptLog(), connection(), undefined, async () => {
      throw refused;
    });
    expect(await settledWithin(open)).toEqual({ error: refused });
  });
});
