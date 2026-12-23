import {
  offerMapScan,
  resetScanOffers,
  SCAN_OFFER_DETAIL,
  scanOfferText
} from '@renderer/features/tips/scanOffer';
import type { ActionTip } from '@renderer/features/tips/tipRegistry';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The offer to scan a MongoDB database: it asks the sidecar once per database per session, and only
 * a click on Scan opens the map in the background and scans.
 */

const target = { connectionId: 'c1', dbName: 'shop' };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: { offer?: boolean; shown?: boolean; openFails?: boolean } = {}) {
  const calls: string[] = [];
  const tips: ActionTip[] = [];
  let offered = options.offer ?? true;
  const asks = vi.fn(async () =>
    offered ? { offer: true, connectionName: 'Prod' } : { offer: false }
  );
  const deps = {
    trpc: {
      databaseMap: {
        offer: { query: asks },
        declineOffer: {
          mutate: vi.fn(async (input: unknown) => {
            calls.push(`decline ${JSON.stringify(input)}`);
            return { ok: true };
          })
        },
        startScan: {
          mutate: vi.fn(async (input: { tabId: string; sampleSize: number }) => {
            calls.push(`scan ${input.tabId} ${input.sampleSize}`);
            return { scanId: 's1' };
          })
        }
      },
      tab: {
        openDatabaseMap: {
          mutate: vi.fn(async (input: { background?: boolean }) => {
            if (options.openFails) throw new Error('no panel');
            calls.push(`open background=${input.background}`);
            return { tab: { id: 'map-1', type: 'database-map' }, existed: false };
          })
        }
      }
    },
    tips: {
      show: vi.fn(),
      offer: vi.fn((tip: ActionTip) => {
        tips.push(tip);
        return options.shown ?? true;
      })
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
  };
  return {
    deps: deps as never,
    calls,
    tips,
    asks,
    toast: deps.toast,
    withdraw: () => {
      offered = false;
    }
  };
}

beforeEach(() => {
  resetScanOffers();
});

describe('offerMapScan', () => {
  it('asks once per database per session, and shows the tip with its words', async () => {
    const t = setup();
    await offerMapScan(t.deps, target);
    await offerMapScan(t.deps, target);
    expect(t.asks).toHaveBeenCalledTimes(1);
    expect(t.tips).toHaveLength(1);
    expect(t.tips[0]).toMatchObject({
      message: scanOfferText('shop', 'Prod'),
      detail: SCAN_OFFER_DETAIL
    });
    expect(t.tips[0]?.actions.map((action) => action.label)).toEqual(['Scan', 'Not now']);
    // Nothing scans or opens without a click.
    expect(t.calls).toEqual([]);
  });

  it('Scan opens the map in the background, then scans in that tab with the default options', async () => {
    const t = setup();
    await offerMapScan(t.deps, target);
    t.tips[0]?.actions[0]?.run();
    await settle();
    expect(t.calls).toEqual(['open background=true', 'scan map-1 100']);
  });

  it('Not now and the close button keep the answer; a failed open scans nothing', async () => {
    const t = setup({ openFails: true });
    await offerMapScan(t.deps, target);
    t.tips[0]?.actions[1]?.run();
    t.tips[0]?.onClose();
    await settle();
    expect(t.calls).toEqual([
      `decline ${JSON.stringify(target)}`,
      `decline ${JSON.stringify(target)}`
    ]);
    t.tips[0]?.actions[0]?.run();
    await settle();
    expect(t.calls.filter((call) => call.startsWith('scan'))).toEqual([]);
  });

  it('no offer from the sidecar shows nothing; a tip that could not show is asked again', async () => {
    const none = setup({ offer: false });
    await offerMapScan(none.deps, target);
    expect(none.tips).toEqual([]);

    resetScanOffers();
    const busy = setup({ shown: false });
    await offerMapScan(busy.deps, target);
    await offerMapScan(busy.deps, target);
    expect(busy.asks).toHaveBeenCalledTimes(2);
  });

  it('names the connection; Scan on a tip that went stale scans nothing', async () => {
    expect(scanOfferText('shop', 'Prod')).toBe(
      'Scan shop on Prod so query results link to the documents they reference?'
    );
    const t = setup();
    await offerMapScan(t.deps, target);
    t.withdraw();
    t.tips[0]?.actions[0]?.run();
    await settle();
    expect(t.calls).toEqual([]);
  });
});
