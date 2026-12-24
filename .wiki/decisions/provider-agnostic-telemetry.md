---
title: Telemetry is anonymous and goes through one provider interface
type: decision
covers:
  - src/sidecar/telemetry/
  - src/sidecar/telemetry/types.ts @3ab4297dbe20
  - src/sidecar/telemetry/telemetryService.ts @c3d2dcf197fd
  - src/sidecar/telemetry/events.ts @23fcdabcb77b
  - src/sidecar/app.ts @ba9512107000
edges:
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
last_verified: 2026-12-22
confidence: high
---

# Telemetry is anonymous and goes through one provider interface

Monghoul sends anonymous usage events, and a user can turn them off. The sidecar sends them through
a `TelemetryProvider` interface, and Mixpanel is the provider. Read this page before you add an
event or change the provider. The trap: a name, a path or a query in an event's payload breaks the
promise to the user. For an event from the sidecar, only a review can catch it.

A `NoopProvider` drops the events when no Mixpanel token is set, and `track()` returns early while
the user has telemetry turned off.

## The two rules

The code holds the privacy rules:

- `distinct_id` is a SHA-256 hash, which `MixpanelProvider` makes from the device fingerprint
  (`getDeviceFingerprint()`). With no fingerprint it hashes a random UUID kept in `ui_state`
  (`ensureDeviceId()`). It is never an account ID.
- No connection strings, DB/collection names, query content, usernames, passwords, or paths are ever passed to `track()`.
- Durations, document counts and sample sizes go as buckets (`<100ms`, `1k-10k`), made at the call
  site, so their exact numbers do not leave the device.
- Telemetry is off until the user turns it on. A switch-off (`uiState.setTelemetryEnabled({ enabled: false })`) sends one last
  `TELEMETRY_DISABLED` event, and then no event goes out.
- With no token, from the build or from `MIXPANEL_TOKEN`, the constructor takes the no-op provider,
  and no event can leave.

A change of provider touches few files:

- Event names and bucketing helpers live in `src/sidecar/telemetry/events.ts`.
- Default properties (`app_version`, `os`, `distribution_channel`, `session_id`, and the lifecycle and theme fields) are added in `TelemetryService.track()`. The provider adds only `distinct_id`, from the id that `identify()` gave it.
- Swapping providers: implement `TelemetryProvider`, add a switch case in `TelemetryService`, change
  `provider: 'mixpanel'` where `src/sidecar/app.ts` builds the `TelemetryService`. Nothing else
  changes.

## Why this matters

- For a renderer-sent event, the code enforces the rule against personal data. `telemetryRouter.ts` parses each payload with that event's schema in `rendererEvents.ts`, and Zod drops the keys the schema does not declare. A sidecar call passes a plain `Record<string, unknown>`, so review holds the rule there. No call site passes a `userId`, `email` or `connectionString` field (search over `src/sidecar/`).
- If Mixpanel becomes a problem (price, terms, region), a change is small.

## Related

- [telemetry-tracking](../guides/telemetry-tracking.md): every event, and the bucketing tables.
