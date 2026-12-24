/**
 * `useConnectionModalBridge`: a flat list of 54 setter forwarders, each of the shape
 * `setFoo: (value) => api.foo.set(value)`.
 *
 * **Why that list needs a test, and why it is not 54 tests.** The connection modal is the widest
 * form in the app, and its fields come in confusable pairs: `port` and `sshPort`, `password` and
 * `sshPassword`, `username` / `sshUsername` / `ldapUsername`, `authMethod` and `sshAuthMethod`,
 * `filteredDatabases` and `protectedDatabases`. A single crossed forwarder writes the wrong field
 * of a connection config: the form shows what the user typed, the save succeeds, and the
 * connection fails later with an error about something they never touched. A controller test
 * cannot see that (its signals are fine), nor can a view test (the view called the handler it was
 * given).
 *
 * So this file asserts the invariant rather than restating the table: every `setX` on the
 * controller writes `api.x` and nothing else, with `x` derived from the setter's own name. That
 * is stronger than a transcribed list: a transcription can be copied wrong the same way the
 * source was, and a new forwarder is covered without anyone adding a case. Anything that
 * legitimately breaks the naming rule is declared below, which keeps the exceptions short.
 *
 * **What is faked.** The bridge's only olas dependency is reading a signal's current value, so
 * `use` and `useField` are mocked to do exactly that and the `api` is a Proxy that mints a
 * `{value, set}` signal per property on demand. A hand-built fake would have to list all 54
 * signals, which is the transcription this file exists to avoid.
 */
import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

vi.mock('@kontsedal/olas-react', () => ({
  useValue: (signal: { value: unknown }) => signal.value,
  useField: (signal: { value: unknown }) => ({ value: signal.value })
}));

import { useConnectionModalBridge } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.bridge';

/** Members the bridge calls or forwards as functions, so the Proxy must not hand back a signal. */
const METHODS = new Set([
  'submit',
  'switchToUriMode',
  'browseX509Certificate',
  'browseKerberosCredentialCache',
  'browseSSHPrivateKey',
  'browseCACertificate',
  'handleTestConnection',
  'handleCancel',
  'handleCancelRequest',
  'applyParsedUri',
  'buildUriFromForm',
  'setTimeoutSeconds'
]);

/** Members the bridge passes straight through as plain values. */
const PLAIN = new Set(['mode', 'connection', 'modalId']);

interface FakeSignal {
  value: unknown;
  set: Mock;
}

let signals: Map<string, FakeSignal>;
let methods: Map<string, Mock>;
let api: never;

beforeEach(() => {
  signals = new Map();
  methods = new Map();
  api = new Proxy(
    {},
    {
      get(_target, property: string) {
        if (PLAIN.has(property)) return `plain:${property}`;
        if (METHODS.has(property)) {
          if (!methods.has(property)) methods.set(property, vi.fn());
          return methods.get(property);
        }
        if (!signals.has(property))
          signals.set(property, { value: `seed:${property}`, set: vi.fn() });
        return signals.get(property);
      }
    }
  ) as never;
});

const build = () => renderHook(() => useConnectionModalBridge(api)).result.current;

/**
 * Setters whose target signal is NOT `setFoo → foo`. Keeping this list short is the point: each
 * entry is a place where the form's naming and the controller's disagree, and a reader can see
 * all of them at once.
 */
const EXCEPTIONS: Record<string, string> = {
  // The acronym is upper-case in the setter and lower-case on the signal.
  setLDAPUsername: 'ldapUsername'
};

/** Setters that call an api METHOD rather than writing a signal. */
const METHOD_BACKED: Record<string, string> = {
  // Takes free text ("30") and has to parse and clamp it, so the controller owns the conversion.
  setTimeoutSeconds: 'setTimeoutSeconds'
};

const expectedSignal = (setter: string) => {
  const declared = EXCEPTIONS[setter];
  if (declared) return declared;
  const rest = setter.slice(3);
  return rest.charAt(0).toLowerCase() + rest.slice(1);
};

const setterNames = (controller: ConnectionModalController) =>
  Object.keys(controller).filter(
    (key) =>
      key.startsWith('set') &&
      typeof (controller as never as Record<string, unknown>)[key] === 'function'
  );

describe('useConnectionModalBridge — every setter writes its own field', () => {
  it('covers a setter list large enough for the sweep to be worth it', () => {
    // A guard on the guard: if the destructuring below ever stopped finding the setters, every
    // case in this file would pass over an empty list.
    expect(setterNames(build()).length).toBeGreaterThan(50);
  });

  it('writes the signal named after each setter, and no other', () => {
    // The whole point. `not.toHaveBeenCalled()` on every OTHER signal is what catches a crossed
    // pair — asserting only that the right one was written would stay green if a forwarder wrote
    // both, and asserting nothing about the others would stay green if it wrote only the wrong
    // one whose name happened to be checked by a different case.
    const controller = build();
    const crossed: string[] = [];
    const missed: string[] = [];

    for (const setter of setterNames(controller)) {
      if (METHOD_BACKED[setter]) continue;
      for (const signal of signals.values()) signal.set.mockClear();

      const probe = `probe:${setter}`;
      (controller as never as Record<string, (v: unknown) => void>)[setter]!(probe);

      const written = [...signals.entries()].filter(
        ([, signal]) => signal.set.mock.calls.length > 0
      );
      const target = expectedSignal(setter);
      if (written.length !== 1 || written[0]![0] !== target) {
        crossed.push(
          `${setter} → ${written.map(([name]) => name).join(', ') || 'nothing'} (expected ${target})`
        );
        continue;
      }
      if (written[0]![1].set.mock.calls[0]![0] !== probe) missed.push(setter);
    }

    expect(crossed).toEqual([]);
    expect(missed).toEqual([]);
  });

  it('passes the value through unchanged rather than coercing it', () => {
    // Several of these fields are arrays or booleans (`filteredCollections`, `sslEnabled`), so a
    // forwarder that stringified or defaulted its argument would corrupt the config while still
    // writing the right signal — which the sweep above cannot see, since it probes with strings.
    // `false` matters twice over: a forwarder with an `|| default` would turn it into `true`.
    const controller = build();

    controller.setFilteredCollections(['a', 'b']);
    controller.setSslEnabled(false);
    controller.setAutoExplain(false);

    expect(signals.get('filteredCollections')!.set).toHaveBeenCalledWith(['a', 'b']);
    expect(signals.get('sslEnabled')!.set).toHaveBeenCalledWith(false);
    expect(signals.get('autoExplain')!.set).toHaveBeenCalledWith(false);
  });

  it('keeps the ssh fields off their non-ssh namesakes', () => {
    // Named explicitly as well as swept, because this is the pair that would actually happen:
    // five adjacent `setSsh*` lines sitting under five `set*` lines with the same tails.
    const controller = build();

    controller.setSshPort(2222);
    controller.setSshPassword('ssh-secret');
    controller.setSshUsername('ssh-user');
    controller.setSshAuthMethod('privateKey');

    expect(signals.get('port')!.set).not.toHaveBeenCalled();
    expect(signals.get('password')!.set).not.toHaveBeenCalled();
    expect(signals.get('username')!.set).not.toHaveBeenCalled();
    expect(signals.get('authMethod')!.set).not.toHaveBeenCalled();
    expect(signals.get('sshPort')!.set).toHaveBeenCalledWith(2222);
    expect(signals.get('sshPassword')!.set).toHaveBeenCalledWith('ssh-secret');
  });

  it('keeps the protected lists off the filter lists', () => {
    // The other confusable pair, and the more dangerous one: write protection and database
    // filtering both hold lists of database and collection names, and crossing them would turn
    // a filter into a write-protection rule or the reverse.
    const controller = build();

    controller.setProtectedDatabases(['prod']);
    controller.setProtectedCollections(['orders']);

    expect(signals.get('filteredCollections')!.set).not.toHaveBeenCalled();
    expect(signals.get('protectedDatabases')!.set).toHaveBeenCalledWith(['prod']);
    expect(signals.get('protectedCollections')!.set).toHaveBeenCalledWith(['orders']);
  });

  it('routes the timeout through the controller, not straight at a signal', () => {
    // The one method-backed setter. It takes free text from the form and the controller parses
    // and clamps it, so writing `api.timeoutMs` directly here would store "30" where the rest of
    // the app expects milliseconds.
    const controller = build();

    controller.setTimeoutSeconds('30');

    expect(methods.get('setTimeoutSeconds')).toHaveBeenCalledWith('30');
    expect(signals.get('timeoutMs')!.set).not.toHaveBeenCalled();
  });
});

describe('useConnectionModalBridge — the reads it unwraps', () => {
  it('hands the view plain values, not signals', () => {
    // What `use`/`useField` are for: the view is `memo()`d over a plain object, so a signal
    // leaking through would arrive as an object that never compares equal and re-render forever.
    const controller = build();

    expect(controller.name).toBe('seed:name');
    expect(controller.uri).toBe('seed:uri');
    expect(controller.host).toBe('seed:host');
    expect(controller.activeTab).toBe('seed:activeTab');
    expect(controller.testStatus).toBe('seed:testStatus');
  });

  it('passes the modal’s own identity straight through', () => {
    // `mode` and `modalId` are not signals — they are what the modal was opened with, so
    // unwrapping them would be reading `.value` off a plain object.
    const controller = build();

    expect(controller.mode).toBe('plain:mode');
    expect(controller.modalId).toBe('plain:modalId');
  });
});

describe('useConnectionModalBridge — the one thing that is genuinely React’s', () => {
  it('stops the form event here and submits through the controller', () => {
    // The documented split: `preventDefault` is React's concern and `submit()` is the
    // controller's. Without the first, submitting the form reloads the window and the modal —
    // and the half-filled connection — is gone.
    const controller = build();
    const preventDefault = vi.fn();

    controller.handleSubmit({ preventDefault } as never);

    expect(preventDefault).toHaveBeenCalled();
    expect(methods.get('submit')).toHaveBeenCalled();
  });

  it('forwards the four browse dialogs and the test-connection action', () => {
    // Each is `() => void api.x()` — the `void` is what keeps a floating promise out of an
    // onClick, and the wrapper is what stops the click event reaching a controller method that
    // takes no arguments.
    const controller = build();

    controller.browseX509Certificate();
    controller.browseKerberosCredentialCache();
    controller.browseSSHPrivateKey();
    controller.browseCACertificate();
    controller.handleTestConnection();
    controller.switchToUriMode();

    for (const name of [
      'browseX509Certificate',
      'browseKerberosCredentialCache',
      'browseSSHPrivateKey',
      'browseCACertificate',
      'handleTestConnection',
      'switchToUriMode'
    ]) {
      expect(methods.get(name), name).toHaveBeenCalledWith();
    }
  });

  it('hands the argument-taking controller methods over unwrapped', () => {
    // `applyParsedUri` and `buildUriFromForm` are passed by reference rather than wrapped,
    // because the view calls them with arguments and reads their return value — a `() => void`
    // wrapper would silently drop both.
    const controller = build();

    expect(controller.applyParsedUri).toBe(methods.get('applyParsedUri'));
    expect(controller.buildUriFromForm).toBe(methods.get('buildUriFromForm'));
    expect(controller.handleCancel).toBe(methods.get('handleCancel'));
    expect(controller.handleCancelRequest).toBe(methods.get('handleCancelRequest'));
  });
});
