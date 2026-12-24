import { describe, expect, it } from 'bun:test';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import {
  type AdmissionPermit,
  PostgresqlAdmission
} from '@sidecar/providers/postgresql/client/postgresqlAdmission';
import { ProviderBusyError } from '@sidecar/providers/providerUnavailable';
import { watchAdmission } from '@sidecar/providers/run/admissionWait';
import { rejection } from '@tests/helpers/rejection';

/** The permits of PostgreSQL user queries. No server is needed: a permit is bookkeeping. */

/** Whether `promise` settled by the end of this turn's microtasks. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    }
  );
  await Bun.sleep(0);
  return done;
}

describe('the bounds', () => {
  it('a profile holds four permits; the fifth waits for a release', async () => {
    const admission = new PostgresqlAdmission();
    const held = await Promise.all([1, 2, 3, 4].map(() => admission.admit('a')));
    const fifth = admission.admit('a');
    expect(await settled(fifth)).toBe(false);
    expect([admission.holding('a'), admission.queued('a')]).toEqual([4, 1]);
    held[0]!.release();
    await fifth;
    expect([admission.holding('a'), admission.queued('a')]).toEqual([4, 0]);
  });

  it('the app holds sixteen across profiles', async () => {
    const admission = new PostgresqlAdmission();
    for (const id of ['a', 'b', 'c', 'd']) {
      for (let i = 0; i < 4; i++) await admission.admit(id);
    }
    // Profile e holds none, but the app holds sixteen.
    const e = admission.admit('e');
    expect(await settled(e)).toBe(false);
  });

  it('a full queue is PROVIDER_BUSY before it queues: 32 for a profile, 128 for the app', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 1 });
    await admission.admit('a');
    const queued = Array.from({ length: 32 }, () => admission.admit('a'));
    queued.forEach((promise) => {
      promise.catch(() => {});
    });
    expect(await rejection(admission.admit('a'))).toBeInstanceOf(ProviderBusyError);
    expect(admission.queued('a')).toBe(32);
    for (let p = 0; p < 3; p++) {
      for (let i = 0; i < 32; i++) admission.admit(`p${p}`).catch(() => {});
    }
    // 32 of a, and 96 of p0-p2: the app has 128 queued.
    expect(await rejection(admission.admit('z'))).toBeInstanceOf(ProviderBusyError);
    expect(admission.queued('z')).toBe(0);
    admission.rejectAll();
  });

  it('a request does not jump the queue of its own profile', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 2, global: 2 });
    const first = await admission.admit('a');
    await admission.admit('a');
    const order: string[] = [];
    const waiting = admission.admit('a').then(() => order.push('waiting'));
    first.release();
    // A permit is free now, but a request of the profile waited first and takes it.
    const late = admission.admit('a').then(() => order.push('late'));
    await waiting;
    expect(await settled(late)).toBe(false);
    expect(order).toEqual(['waiting']);
    admission.rejectAll();
    await late.catch(() => {});
  });
});

describe('the order', () => {
  it('a profile queue is first in, first out', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 1 });
    const held = await admission.admit('a');
    const order: number[] = [];
    const waiters = [1, 2, 3].map((n) =>
      admission.admit('a').then((permit) => {
        order.push(n);
        permit.release();
      })
    );
    held.release();
    await Promise.all(waiters);
    expect(order).toEqual([1, 2, 3]);
  });

  it('a free permit goes to the next profile in turn, so one busy profile cannot hold back another', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 4, global: 1 });
    const held = await admission.admit('a');
    const order: string[] = [];
    const permits: AdmissionPermit[] = [];
    const queue = (id: string) =>
      admission.admit(id).then((permit) => {
        order.push(id);
        permits.push(permit);
      });
    const all = [queue('a'), queue('a'), queue('a'), queue('b'), queue('c')];
    held.release();
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(0);
      permits.shift()?.release();
    }
    await Promise.all(all);
    // a was served last (the held permit), so b and c come before a's second request.
    expect(order).toEqual(['b', 'c', 'a', 'a', 'a']);
  });

  it('a profile at its own bound is passed over, even when it was served longest ago', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 2 });
    await admission.admit('a');
    const d = await admission.admit('d');
    const a2 = admission.admit('a');
    const d2 = admission.admit('d');
    d.release();
    // a was served first, but it holds its one permit: d's second request takes the free one.
    expect(await settled(d2)).toBe(true);
    expect(await settled(a2)).toBe(false);
    expect(admission.holding('a')).toBe(1);
    admission.rejectAll();
    await a2.catch(() => {});
  });

  it('a profile at its own bound is passed over in the turn', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 2 });
    await admission.admit('a');
    const b = await admission.admit('b');
    const second = admission.admit('a');
    const c = admission.admit('c');
    b.release();
    // a holds its one permit, so c takes the free one.
    expect(await settled(c)).toBe(true);
    expect(await settled(second)).toBe(false);
    admission.rejectAll();
    await second.catch(() => {});
  });
});

describe('cancel and close', () => {
  it('a cancel while queued removes the entry at once with the signal reason; no permit is held', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 1 });
    const held = await admission.admit('a');
    const abort = new AbortController();
    const queued = admission.admit('a', abort.signal);
    const reason = new Error('stopped');
    abort.abort(reason);
    expect(await rejection<unknown>(queued)).toBe(reason);
    expect(admission.queued('a')).toBe(0);
    held.release();
    expect(admission.holding('a')).toBe(0);
    // The control: the next request takes the permit at once.
    expect(await settled(admission.admit('a'))).toBe(true);
  });

  it('an aborted signal is refused before it queues', async () => {
    const admission = new PostgresqlAdmission();
    const abort = new AbortController();
    abort.abort(new Error('gone'));
    // A rejected promise, not a throw.
    expect(((await rejection(admission.admit('a', abort.signal))) as Error).message).toBe('gone');
    expect(admission.holding('a')).toBe(0);
  });

  it('a cancel after the grant does not take the permit back', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 1 });
    const held = await admission.admit('a');
    const abort = new AbortController();
    const queued = admission.admit('a', abort.signal);
    held.release();
    const permit = await queued;
    abort.abort(new Error('late'));
    expect(admission.holding('a')).toBe(1);
    permit.release();
    permit.release();
    expect(admission.holding('a')).toBe(0);
  });

  it('a second release of one permit frees nothing more', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 4, global: 1 });
    const permit = await admission.admit('a');
    permit.release();
    permit.release();
    await admission.admit('a');
    // The app holds its one permit again, so the next request waits.
    expect(await settled(admission.admit('b'))).toBe(false);
    admission.rejectAll();
  });

  it('a closed profile rejects its queue with CONNECTION_CANCELLED; another profile keeps its queue', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1, global: 2 });
    await admission.admit('a');
    await admission.admit('b');
    const a = admission.admit('a');
    const b = admission.admit('b');
    admission.rejectQueued('a');
    expect(((await rejection(a)) as Error).message).toBe(CONNECTION_CANCELLED);
    expect(await settled(b)).toBe(false);
    expect(admission.queued('b')).toBe(1);
    admission.rejectAll();
    await b.catch(() => {});
  });
});

describe('the wait for a slot', () => {
  it('a queued request reports its wait to its signal; a grant, a stop or a close ends it', async () => {
    const admission = new PostgresqlAdmission({ perProfile: 1 });
    const events: string[] = [];
    const watched = (name: string) => {
      const stop = new AbortController();
      watchAdmission(stop.signal, {
        start: () => events.push(`${name} start`),
        end: () => events.push(`${name} end`)
      });
      return stop;
    };
    const first = await admission.admit('a', watched('first').signal);
    // A request with room never waits.
    expect(events).toEqual([]);
    const granted = admission.admit('a', watched('granted').signal);
    const stop = watched('stopped');
    const stopped = admission.admit('a', stop.signal);
    const closed = admission.admit('a', watched('closed').signal);
    expect(events).toEqual(['granted start', 'stopped start', 'closed start']);
    stop.abort(new Error('stopped'));
    await rejection(stopped);
    expect(events.at(-1)).toBe('stopped end');
    first.release();
    const second = await granted;
    expect(events.at(-1)).toBe('granted end');
    admission.rejectQueued('a');
    await rejection(closed);
    expect(events.at(-1)).toBe('closed end');
    second.release();
  });
});
