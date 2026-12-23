/**
 * The OIDC block and the footer's sign-in wait, rendered through the real controller and bridge:
 * each control's name for a screen reader, the Tab order of the block, the hint under "Trust this
 * server", URI mode's block, and the footer's waiting state with its live region.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { useConnectionModalBridge } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.bridge';
import { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { ConnectionModalForm } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.view';
import { createAppEvents } from '@renderer/platform/events';
import { OIDC_WAITING_TEXT } from '@shared/oidcSignIn';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { describe, expect, it, vi } from 'vitest';

type Api = ReturnType<typeof mount>['api'];

/** A checkbox's name is its label and then its help, as the primitive draws both in its label. */
const TRUST = /^Trust this server with my sign-in/;
const STAY = /^Stay signed in/;

function mount() {
  const events = createAppEvents();
  const operations: string[] = [];
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        test: {
          mutate: vi.fn((vars: { operationId: string }) => {
            operations.push(vars.operationId);
            return new Promise(() => {});
          })
        }
      },
      operations: { cancelTask: { mutate: vi.fn(async () => ({ stopped: true })) } },
      providerCatalog: fakeCatalogRoutes(() => [])
    },
    events,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFile: vi.fn() },
    opener: { openUrl: vi.fn(async () => {}) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const { api } = createTestController(connectionModalController, {
    deps: deps as never,
    props: { mode: 'add', modalId: 'modal-1' }
  });
  providerProfilesListQuery.setData(() => []);
  return { api, deps, events, operations };
}

function Form({ api }: { api: Api }) {
  return <ConnectionModalForm controller={useConnectionModalBridge(api)} />;
}

function renderOidcForm(host = 'db.example.com') {
  const fixture = mount();
  act(() => {
    fixture.api.connectionMode.set('form');
    fixture.api.host.set(host);
    fixture.api.selectAuthMethod('oidc');
  });
  render(<Form api={fixture.api} />);
  return fixture;
}

describe('the OIDC block', () => {
  it('names every control for a screen reader, and shows no password or auth database', () => {
    renderOidcForm();
    expect(
      screen.getByText(
        "Monghoul opens your identity provider's page in the browser when it connects. It stores no password."
      )
    ).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Username' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Redirect URI' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: TRUST })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: STAY })).toBeTruthy();
    expect(screen.queryByText('Password')).toBeNull();
    expect(screen.queryByText('Save password')).toBeNull();
    expect(screen.queryByText('Authentication Database')).toBeNull();
  });

  it('takes the Tab order of reading: username, Redirect URI, trust, stay signed in', () => {
    renderOidcForm();
    const order = [
      screen.getByRole('textbox', { name: 'Username' }),
      screen.getByRole('textbox', { name: 'Redirect URI' }),
      screen.getByRole('checkbox', { name: TRUST }),
      screen.getByRole('checkbox', { name: STAY })
    ];
    for (let i = 1; i < order.length; i++) {
      // Each control follows the one before it in the document, and none takes a tabindex.
      expect(order[i - 1]!.compareDocumentPosition(order[i]!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
      expect(order[i]!.getAttribute('tabindex')).toBeNull();
    }
  });

  it('shows the default address as the placeholder, and a wrong one as the field error', () => {
    const { api } = renderOidcForm();
    const field = screen.getByRole('textbox', { name: 'Redirect URI' }) as HTMLInputElement;
    expect(field.placeholder).toBe('http://localhost:27097/redirect');
    fireEvent.change(field, { target: { value: 'http://example.com:9000/cb' } });
    expect(api.oidcRedirectUri.value).toBe('http://example.com:9000/cb');
    expect(screen.getByText(/must be a loopback http address/)).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });

  it('says under the checkbox that this server needs trust, until it is on', () => {
    renderOidcForm('db.example.com');
    expect(screen.getByTestId('connection-oidc-trust-needed').textContent).toBe(
      'This server is not MongoDB Atlas or this computer, so it needs this setting to get your sign-in.'
    );
    fireEvent.click(screen.getByRole('checkbox', { name: TRUST }));
    expect(screen.queryByTestId('connection-oidc-trust-needed')).toBeNull();
  });

  it('says nothing about trust for an Atlas host', () => {
    renderOidcForm('cluster0.abc12.mongodb.net');
    expect(screen.queryByTestId('connection-oidc-trust-needed')).toBeNull();
  });

  it('URI mode shows the settings under an OIDC string, without the username', () => {
    const { api } = mount();
    act(() => api.uri.set('mongodb://alice@db.example.com:27026/?authMechanism=MONGODB-OIDC'));
    render(<Form api={api} />);
    expect(screen.getByText('OIDC Sign-in')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Redirect URI' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Username' })).toBeNull();
  });

  it('URI mode says a machine sign-in string is one the app cannot do', () => {
    const { api } = mount();
    act(() =>
      api.uri.set(
        'mongodb://db.example.com/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure'
      )
    );
    render(<Form api={api} />);
    expect(screen.getByText(/asks for an OIDC machine sign-in/)).toBeTruthy();
  });
});

describe("the footer's sign-in wait", () => {
  it('says what is happening, names the provider, offers the page again, and ends', async () => {
    const { api, deps, events, operations } = renderOidcForm('localhost');
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');

    await act(async () => {
      fireEvent.click(screen.getByTestId('connection-test-btn'));
      await Promise.resolve();
    });
    const operationId = operations[0]!;
    act(() =>
      events.oidcSignInStarted.emit({
        signInId: 's1',
        connectionId: `test:${operationId}`,
        operationId,
        authorizationUrl: 'https://login.example.com/authorize',
        providerHost: 'login.example.com'
      })
    );
    // The same live region speaks the wait.
    expect(within(region).getByText(`${OIDC_WAITING_TEXT} Sign in at login.example.com.`)).toBe(
      screen.getByTestId('connection-sign-in-waiting')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open the page again' }));
    await act(async () => {});
    expect(deps.opener.openUrl).toHaveBeenCalledWith('https://login.example.com/authorize');

    // Cancel stays where Test Connection was, and stops the Test.
    const cancel = screen
      .getAllByRole('button', { name: 'Cancel' })
      .find((button) => !(button as HTMLButtonElement).disabled);
    fireEvent.click(cancel!);
    expect(deps.trpc.operations.cancelTask.mutate).toHaveBeenCalled();
    expect(api.signInWaitingAt.value).toBeNull();
    expect(screen.queryByTestId('connection-sign-in-waiting')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open the page again' })).toBeNull();
    expect(screen.getByRole('status')).toBe(region);
  });
});
