import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { broadcastEvent, subscribe } from '@sidecar/platform/eventBus';

// The eventBus uses a module-level Set of subscribers.
// We unsubscribe all handlers registered during each test to keep isolation.
let cleanupFns: (() => void)[];

function trackedSubscribe(handler: (event: any) => void) {
  const unsub = subscribe(handler);
  cleanupFns.push(unsub);
  return unsub;
}

beforeEach(() => {
  cleanupFns = [];
});

import { afterEach } from 'bun:test';

afterEach(() => {
  for (const fn of cleanupFns) fn();
});

describe('eventBus', () => {
  describe('subscribe', () => {
    it('returns an unsubscribe function', () => {
      const unsub = trackedSubscribe(mock(() => {}));
      expect(typeof unsub).toBe('function');
    });

    it('receives events after subscribing', () => {
      const handler = mock(() => {});
      trackedSubscribe(handler);
      broadcastEvent({ type: 'test' });
      expect(handler).toHaveBeenCalledWith({ type: 'test' });
    });

    it('stops receiving events after unsubscribing', () => {
      const handler = mock(() => {});
      const unsub = trackedSubscribe(handler);
      unsub();
      broadcastEvent({ type: 'test' });
      expect(handler).not.toHaveBeenCalled();
    });

    it('supports multiple subscribers', () => {
      const h1 = mock(() => {});
      const h2 = mock(() => {});
      trackedSubscribe(h1);
      trackedSubscribe(h2);
      broadcastEvent({ type: 'multi' });
      expect(h1).toHaveBeenCalledTimes(1);
      expect(h2).toHaveBeenCalledTimes(1);
    });

    it('unsubscribing one does not affect others', () => {
      const h1 = mock(() => {});
      const h2 = mock(() => {});
      const unsub1 = trackedSubscribe(h1);
      trackedSubscribe(h2);
      unsub1();
      broadcastEvent({ type: 'test' });
      expect(h1).not.toHaveBeenCalled();
      expect(h2).toHaveBeenCalledTimes(1);
    });

    it('calling unsubscribe twice is safe', () => {
      const handler = mock(() => {});
      const unsub = trackedSubscribe(handler);
      unsub();
      expect(() => unsub()).not.toThrow();
    });
  });

  describe('broadcastEvent', () => {
    it('passes event data with payload to subscribers', () => {
      const handler = mock(() => {});
      trackedSubscribe(handler);
      broadcastEvent({ type: 'data', payload: { key: 'value' } });
      expect(handler).toHaveBeenCalledWith({
        type: 'data',
        payload: { key: 'value' }
      });
    });

    it('does not throw when no subscribers', () => {
      expect(() => broadcastEvent({ type: 'lonely' })).not.toThrow();
    });

    it('isolates subscriber errors — one failure does not stop others', () => {
      const bad = mock(() => {
        throw new Error('boom');
      });
      const good = mock(() => {});
      trackedSubscribe(bad);
      trackedSubscribe(good);
      expect(() => broadcastEvent({ type: 'test' })).not.toThrow();
      expect(bad).toHaveBeenCalled();
      expect(good).toHaveBeenCalled();
    });

    it('delivers events in subscription order', () => {
      const order: number[] = [];
      trackedSubscribe(() => order.push(1));
      trackedSubscribe(() => order.push(2));
      trackedSubscribe(() => order.push(3));
      broadcastEvent({ type: 'order' });
      expect(order).toEqual([1, 2, 3]);
    });
  });
});
