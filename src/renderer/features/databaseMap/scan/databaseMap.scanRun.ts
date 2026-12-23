/**
 * The Database Map tab's scan: the options it sends and the start of a scan. The scan itself
 * belongs to the sidecar, which pushes its progress into the map, so the tab only starts it.
 *
 * - The options seed once from the last scan's, when the map first arrives. A change by the user
 *   before that keeps the user's options.
 * - Scan and Resume wait until the options are seeded, or until the map read failed, so a first
 *   click does not send the defaults in place of the options the database was scanned with.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import {
  type DatabaseMap,
  DEFAULT_SCAN_OPTIONS,
  type ScanOptions
} from '@shared/databaseMap/databaseMap';

interface MapScanStart {
  resume?: boolean;
  only?: string[];
  sampleSize?: number;
}

export function createMapScanRun(
  ctx: Ctx,
  args: {
    map: ReadSignal<DatabaseMap | undefined>;
    /** The map read failed, so nothing is known about the last scan. */
    readFailed: ReadSignal<boolean>;
    target: () => { connectionId: string; dbName: string };
    tabId: string;
  }
) {
  const { map, readFailed, target, tabId } = args;
  const scanOptions = signal<ScanOptions>(DEFAULT_SCAN_OPTIONS);
  /** True once `scanOptions` holds the last scan's options. */
  const scanOptionsSeeded = signal(false);
  /** The user changed an option, so the seed leaves `scanOptions` as it is. */
  let scanOptionsChanged = false;

  // The last scan's options, once, when the map first arrives. A database never scanned
  // keeps the defaults. A read that failed leaves the seed open for a later answer.
  ctx.effect(() => {
    const m = map.value;
    if (!m || scanOptionsSeeded.peek()) return;
    const last = m.scan?.options;
    if (last && !scanOptionsChanged) scanOptions.set(last);
    scanOptionsSeeded.set(true);
  });

  /**
   * Scan and Resume may send `scanOptions`: they hold the last scan's options, or the map read
   * failed. A failed read is never a dead end: Scan sends the defaults, because nothing is known,
   * and a started scan pushes, so the map reads again.
   */
  const scanOptionsReady = computed(
    () => scanOptionsSeeded.value || (!map.value && readFailed.value)
  );

  async function runScan(extra: MapScanStart) {
    const options = scanOptions.peek();
    try {
      await ctx.deps.trpc.databaseMap.startScan.mutate({
        ...target(),
        sampleSize: extra.sampleSize ?? options.sampleSize,
        deadlineSeconds: options.deadlineSeconds,
        verify: options.verify,
        tabId,
        ...(extra.resume ? { resume: true } : {}),
        ...(extra.only ? { only: extra.only } : {})
      });
    } catch (error) {
      ctx.deps.toast.error('The scan did not start', {
        detail: errorMessage(error, 'Unknown error')
      });
    }
  }

  return {
    scanOptions,
    scanOptionsReady,
    runScan,
    setScanOptions(next: ScanOptions) {
      scanOptionsChanged = true;
      scanOptions.set(next);
    },
    /** Asks the sidecar to stop the running scan; a failure leaves the scan as it is. */
    stopScan() {
      void ctx.deps.trpc.databaseMap.stopScan.mutate(target()).catch(() => {});
    }
  };
}
