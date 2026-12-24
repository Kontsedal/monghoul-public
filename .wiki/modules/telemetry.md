---
title: Telemetry (src/sidecar/telemetry/)
type: module
covers:
  - src/sidecar/telemetry/
edges:
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: related, target: ../decisions/provider-agnostic-telemetry.md}
last_verified: 2026-12-22
confidence: high
---

# Telemetry (`src/sidecar/telemetry/`)

Telemetry sends usage events, such as "a query ran", to an analytics service. An event holds no
personal data, and its numbers are buckets and not exact values. The code can use another analytics
service through one interface. Read this page before you add an event. The trap:
`telemetryRouter.ts` rejects an event from the renderer that has no schema in `rendererEvents.ts`,
and drops a payload that does not match the schema.
The reasons are in [provider-agnostic-telemetry](../decisions/provider-agnostic-telemetry.md).

## Files

| File | Purpose |
|---|---|
| `telemetryService.ts` | Public entry. Switches on provider config, merges default props (`app_version`, `os`, `distribution_channel`, `session_id`, then `days_since_install`, `launch_number`, `theme` and `theme_mode` once known), holds singleton getter `getTelemetry()` |
| `deviceFingerprint.ts` | `getDeviceFingerprint()`: the `DEVICE_FINGERPRINT` that the Tauri shell passes, or an empty string when the variable is missing: the shell could not read the machine id, or the sidecar runs without the shell. Then `TelemetryService.init` takes `ui_state.device_id`. Only telemetry reads it |
| `events.ts` | Event name constants (`TelemetryEvents`) + bucketing helpers (`durationBucket`, `docCountBucket`, `sampleSizeBucket`, `errorCategory`) |
| `types.ts` | `TelemetryProvider` interface — what providers must implement |
| `rendererEvents.ts` | `RENDERER_EVENT_SCHEMAS`: the events the renderer may send, one Zod schema each |
| `telemetryRouter.ts` | The `telemetry` tRPC router. `track` accepts only a name in `RENDERER_EVENT_NAMES` and forwards the parsed payload. `setThemeContext` sets the theme fields |
| `src/sidecar/telemetry/providers/mixpanelProvider.ts` | Mixpanel server-side SDK adapter |
| `src/sidecar/telemetry/providers/noopProvider.ts` | Silent no-op (when disabled or `MIXPANEL_TOKEN` empty) |
| `index.ts` | Barrel |

## Configuration

- `MIXPANEL_TOKEN` — baked at compile time by `scripts/release/build-server.ts`. Only the official builds carry a token. With no token the constructor picks `NoopProvider`, so the build sends nothing. See [pitfalls/env-vars-baked-at-compile-time](../pitfalls/env-vars-baked-at-compile-time.md).
- Runtime opt-in: `ui_state.telemetry_enabled`, off in a new row (`UIStateRepository` writes `false`, because the column's SQL default is still 1 and has no stage that changes it). It is flipped via `uiState.setTelemetryEnabled` mutation. Takes effect immediately, and sends `telemetry:disabled` before it turns off.

## Identifiers

| Field | Source | Stability |
|---|---|---|
| `distinct_id` | The first 32 hex characters of the SHA-256 of the device fingerprint (`getDeviceFingerprint()`), or of `ui_state.device_id` when there is no fingerprint. `MixpanelProvider.identify` hashes it, so the raw ID never leaves the machine | Per machine. Not tied to identity |
| `session_id` | UUID generated on sidecar startup | Per app launch. Groups events into a session |

Mixpanel's SDK runs with `geolocate: true`, so the service derives a place from the IP address of the request.

## Event inventory (summary)

`TelemetryEvents` in `events.ts` holds every event name, in groups: the app's lifecycle, connections, queries, writes, export and import, schema and data, administration, settings, AI Access, and the interface. The renderer sends the events that have a schema in `rendererEvents.ts`, and the sidecar sends the others.

The connection, query, write, import, export, Generate Data and Database Map events
carry `provider`. Its value is the database engine: `mongodb`, `postgresql`, `clickhouse`, `sqlite` or `redis`. It is
not the analytics provider.

The full reference with its property tables is
[telemetry-tracking](../guides/telemetry-tracking.md).

## How to navigate

- "Add a new event" → add it to `TelemetryEvents` in `events.ts`, call `getTelemetry().track(...)`
  at the tracking point, and update [telemetry-tracking](../guides/telemetry-tracking.md). A
  renderer-sent event also needs its schema in `rendererEvents.ts`, or `telemetryRouter.ts` rejects
  it.
- "Swap to a different provider" → implement `TelemetryProvider`, add its name to `TelemetryConfig` and a switch case in `TelemetryService`, change `provider: 'mixpanel'` in `app.ts`.
- "Why does X event have category Y?" → grep `errorCategory()` in `events.ts` for the pattern table.

## Related

- [outside-servers](../guides/outside-servers.md): every outside server the app calls, telemetry among them.
- [decisions/provider-agnostic-telemetry](../decisions/provider-agnostic-telemetry.md) — the design contract.
- [telemetry-tracking](../guides/telemetry-tracking.md): the event reference.
