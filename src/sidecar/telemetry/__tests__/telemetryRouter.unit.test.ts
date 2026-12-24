/**
 * The renderer telemetry channel, and the two gates that make it safe to have one.
 *
 * This is the only procedure that forwards a payload the RENDERER composed, and the renderer
 * holds collection names, field names and query text. A leak here would be invisible: the event
 * still arrives, and a column nobody meant to collect fills up with somebody's schema. So the
 * gates are tested from the attacking side. The most important case is `strips a property nobody
 * declared`: it fails silently if the router ever forwards `input.properties` instead of
 * `parsed.data`, which is a one-word edit.
 */
import { beforeEach, describe, expect, it } from 'bun:test';
import { TelemetryEvents } from '@sidecar/telemetry';
import { createTelemetryRouter } from '@sidecar/telemetry/telemetryRouter';
import type { TelemetryDeps } from '@sidecar/telemetry/telemetryService';
import { TelemetryService } from '@sidecar/telemetry/telemetryService';
import type { TelemetryProvider } from '@sidecar/telemetry/types';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

function recordingProvider() {
  const tracked: Array<{ event: string; props?: Record<string, unknown> }> = [];
  const provider: TelemetryProvider = {
    init: () => {},
    identify: () => {},
    track: (event, props) => {
      tracked.push({ event, props });
    },
    flush: async () => {},
    shutdown: async () => {}
  };
  return { provider, tracked };
}

const deps: TelemetryDeps = {
  getDeviceId: async () => 'device',
  ensureDeviceId: async () => 'device',
  getFingerprint: () => 'fingerprint',
  isTelemetryEnabled: async () => true,
  setTelemetryEnabled: async () => {},
  getAppVersion: () => '1.12.0',
  getDistributionChannel: () => 'direct'
};

type Caller = {
  track: (input: { event: string; properties?: Record<string, unknown> }) => Promise<void>;
};

let tracked: Array<{ event: string; props?: Record<string, unknown> }>;
let caller: Caller;

beforeEach(async () => {
  const rec = recordingProvider();
  tracked = rec.tracked;
  // The constructor writes the module-global the router reaches through `getTelemetry()`, so
  // building one here is what points the router at this provider.
  const service = new TelemetryService({ token: '' }, deps);
  (service as unknown as { provider: TelemetryProvider }).provider = rec.provider;
  await service.init();

  caller = createCallerFactory(createTelemetryRouter())({}) as unknown as Caller;
});

describe('a declared event', () => {
  it('reaches the provider with its properties', async () => {
    await caller.track({
      event: TelemetryEvents.RESULT_VIEW_CHANGED,
      properties: { view: 'tree' }
    });

    expect(tracked).toHaveLength(1);
    expect(tracked[0]?.event).toBe('result:view_changed');
    expect(tracked[0]?.props?.['view']).toBe('tree');
  });

  it('accepts an event whose schema takes no properties', async () => {
    await caller.track({ event: TelemetryEvents.WINDOW_DETACHED });
    expect(tracked).toHaveLength(1);
    expect(tracked[0]?.event).toBe('window:detached');
  });
});

describe('the name gate', () => {
  /** A renderer cannot invent an event. tRPC refuses it before the handler runs. */
  it('refuses a name that is not on the allowlist', async () => {
    // `rejection()`, not `.rejects.` — see `pitfalls/bun-rejects-matcher.md`.
    const error = await rejection(caller.track({ event: 'query:executed' }));
    // The cause: the input schema refuses the name before the handler runs.
    expect((error as { code?: string }).code).toBe('BAD_REQUEST');
    expect(tracked).toEqual([]);
  });

  it('refuses a name that is not an event at all', async () => {
    const error = await rejection(caller.track({ event: 'anything:at:all' }));
    // The cause: the input schema refuses the name before the handler runs.
    expect((error as { code?: string }).code).toBe('BAD_REQUEST');
    expect(tracked).toEqual([]);
  });

  /**
   * `query:executed` is a REAL event and is still refused, because it is not a renderer event.
   * A renderer that could send it would be able to forge the sidecar's own measurements.
   */
  it('refuses a real sidecar event sent from the renderer', async () => {
    const error = await rejection(
      caller.track({ event: TelemetryEvents.CONNECTION_CREATED, properties: { auth_method: 'x' } })
    );
    // The cause: the input schema refuses the name before the handler runs.
    expect((error as { code?: string }).code).toBe('BAD_REQUEST');
    expect(tracked).toEqual([]);
  });
});

describe('the property gate', () => {
  /**
   * Zod strips what the schema does not declare, and the router forwards `parsed.data`. Forward
   * `input.properties` instead and this is the only test that notices.
   */
  it('strips a property nobody declared', async () => {
    await caller.track({
      event: TelemetryEvents.RESULT_VIEW_CHANGED,
      properties: {
        view: 'tree',
        collectionName: 'customers',
        dbName: 'production',
        queryText: "db.customers.find({ email: 'a@b.c' })"
      }
    });

    expect(tracked).toHaveLength(1);

    // `TelemetryService.track` adds its own super properties, so the assertion is about what is
    // left once those are removed: the schema's keys and nothing else.
    const SUPER_PROPERTIES = ['app_version', 'distribution_channel', 'os', 'tier', 'session_id'];
    const fromTheRenderer = Object.fromEntries(
      Object.entries(tracked[0]?.props ?? {}).filter(([key]) => !SUPER_PROPERTIES.includes(key))
    );
    expect(fromTheRenderer).toEqual({ view: 'tree' });

    // Named individually too, so a failure says WHICH one leaked rather than "objects differ".
    expect(tracked[0]?.props?.['collectionName']).toBeUndefined();
    expect(tracked[0]?.props?.['dbName']).toBeUndefined();
    expect(tracked[0]?.props?.['queryText']).toBeUndefined();
  });

  it('drops an event whose declared property is the wrong type', async () => {
    await caller.track({
      event: TelemetryEvents.RESULT_VIEW_CHANGED,
      properties: { view: { nested: 'object' } }
    });
    expect(tracked).toEqual([]);
  });

  /** An enum is a closed set, so a view this build does not know is not forwarded. */
  it('drops a value outside its enum', async () => {
    await caller.track({
      event: TelemetryEvents.RESULT_VIEW_CHANGED,
      properties: { view: 'spreadsheet' }
    });
    expect(tracked).toEqual([]);
  });

  it('drops an event missing a required property', async () => {
    await caller.track({ event: TelemetryEvents.RESULT_VIEW_CHANGED });
    expect(tracked).toEqual([]);
  });

  it('the document events carry `provider`, and only `mongodb`', async () => {
    await caller.track({
      event: TelemetryEvents.DOCUMENT_EDITED,
      properties: { provider: 'mongodb', mode: 'inline_saved' }
    });
    await caller.track({
      event: TelemetryEvents.DOCUMENT_DELETED,
      properties: { provider: 'mongodb', count_bucket: '2-5' }
    });
    await caller.track({
      event: TelemetryEvents.DOCUMENT_EDITED,
      properties: { provider: 'postgresql', mode: 'inline_saved' }
    });
    await caller.track({
      event: TelemetryEvents.DOCUMENT_DELETED,
      properties: { count_bucket: '1' }
    });
    expect(tracked.map(({ event, props }) => [event, props?.['provider']])).toEqual([
      ['document:edited', 'mongodb'],
      ['document:deleted', 'mongodb']
    ]);
  });

  /**
   * A bad payload must not throw. Telemetry never breaks the thing it measures, so a caller with
   * a wrong shape loses its event and the user's action still completes.
   */
  it('does not throw when the payload is wrong', async () => {
    const settled = await caller.track({
      event: TelemetryEvents.RESULT_VIEW_CHANGED,
      properties: { view: 9 }
    });
    expect(settled).toBeUndefined();
    expect(tracked).toEqual([]);
  });
});
