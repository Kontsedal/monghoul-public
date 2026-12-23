import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { ConnectionModalView } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.view';
import { everyDatabaseWords } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilterRow';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fakeTreeFilterEditor } from '@tests/helpers/client/fakeTreeFilter';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbe {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  'data-testid'?: string;
}

interface AutocompleteProbe {
  value: string;
  onChange: (value: string) => void;
  onSelect: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder: string;
}

const probes = vi.hoisted(() => ({
  selects: [] as SelectProbe[],
  autocompletes: [] as AutocompleteProbe[]
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('section', { role: 'dialog', 'aria-label': title }, children)
}));

vi.mock('@renderer/components/autocompleteInput', () => ({
  AutocompleteInput: (props: AutocompleteProbe) => {
    probes.autocompletes.push(props);
    return React.createElement(
      'div',
      null,
      React.createElement('input', {
        placeholder: props.placeholder,
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.value)
      }),
      props.options.map((option) =>
        React.createElement(
          'button',
          { type: 'button', key: option.value, onClick: () => props.onSelect(option.value) },
          option.label
        )
      )
    );
  }
}));

vi.mock('@renderer/components/colorPicker', () => ({
  ColorPicker: ({
    value,
    onChange,
    predefinedColors
  }: {
    value: string;
    onChange: (value: string) => void;
    predefinedColors: string[];
  }) =>
    React.createElement(
      'button',
      {
        type: 'button',
        'aria-label': `Color ${value}`,
        onClick: () => onChange(predefinedColors[0]!)
      },
      value
    )
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({
    children,
    title,
    'data-testid': testId
  }: {
    children: React.ReactNode;
    title?: string;
    'data-testid'?: string;
  }) => React.createElement('div', { role: 'alert', 'data-testid': testId }, title, children)
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({
    children,
    loading,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    variant?: string;
    size?: string;
  }) => React.createElement('button', { ...props, 'data-loading': loading }, children)
}));

vi.mock('@renderer/primitives/form/checkbox', () => ({
  // `data-testid` is forwarded because the real primitive forwards it (onto its <label>); a stub
  // that silently drops a prop makes a case that queries by it fail with the view in the DOM.
  Checkbox: ({
    checked,
    onChange,
    label,
    'data-testid': dataTestId
  }: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: string;
    'data-testid'?: string;
  }) =>
    React.createElement(
      'label',
      { 'data-testid': dataTestId },
      React.createElement('input', {
        type: 'checkbox',
        checked,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.checked)
      }),
      label
    )
}));

vi.mock('@renderer/primitives/form/fileLocationPicker', () => ({
  FileLocationPicker: ({
    value,
    onChange,
    onBrowse,
    placeholder
  }: {
    value: string;
    onChange: (value: string) => void;
    onBrowse: () => void;
    placeholder: string;
  }) =>
    React.createElement(
      'div',
      null,
      React.createElement('input', {
        value,
        placeholder,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value)
      }),
      React.createElement(
        'button',
        { type: 'button', onClick: onBrowse, 'aria-label': `Browse ${placeholder}` },
        'Browse'
      )
    )
}));

vi.mock('@renderer/primitives/form/input', () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbe) => {
    probes.selects.push(props);
    return React.createElement(
      'select',
      {
        value: props.value,
        'data-testid': props['data-testid'],
        'data-current-value': props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('@renderer/primitives/form/tagList', () => ({
  TagList: ({ items, onRemove }: { items: string[]; onRemove: (item: string) => void }) =>
    React.createElement(
      'div',
      null,
      items.map((item) =>
        React.createElement(
          'button',
          { type: 'button', key: item, onClick: () => onRemove(item) },
          `Remove ${item}`
        )
      )
    )
}));

vi.mock('@renderer/primitives/layout/formSection', () => ({
  FormField: ({
    children,
    label,
    description,
    error
  }: {
    children: React.ReactNode;
    label: string;
    description?: string;
    error?: string;
  }) =>
    // The description is an attribute, so it does not change the name of a control inside.
    React.createElement(
      'label',
      { 'data-description': description },
      label,
      children,
      error && React.createElement('span', null, error)
    ),
  FormGrid: ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', null, children),
  FormSection: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('fieldset', null, React.createElement('legend', null, title), children)
}));

vi.mock('@renderer/primitives/modal/modalContent', () => ({
  ModalContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement('main', null, children)
}));

vi.mock('@renderer/primitives/modal/modalFooter', () => ({
  ModalFooter: ({
    children,
    leftContent,
    onCancel
  }: {
    children: React.ReactNode;
    leftContent: React.ReactNode;
    onCancel: () => void;
  }) =>
    React.createElement(
      'footer',
      null,
      leftContent,
      React.createElement('button', { type: 'button', onClick: onCancel }, 'Close'),
      children
    )
}));

vi.mock('@renderer/primitives/modal/modalTabBar', () => ({
  ModalTabBar: ({
    tabs,
    onTabChange
  }: {
    tabs: Array<{ key: string; label: string; testId?: string }>;
    onTabChange: (key: string) => void;
  }) =>
    React.createElement(
      'nav',
      null,
      tabs.map((tab) =>
        React.createElement(
          'button',
          {
            type: 'button',
            key: tab.key,
            'data-testid': tab.testId,
            onClick: () => onTabChange(tab.key)
          },
          tab.label
        )
      )
    )
}));

function makeController(
  overrides: Partial<ConnectionModalController> = {}
): ConnectionModalController {
  const fn = vi.fn();
  return {
    mode: 'add',
    modalId: 'connection-1',
    secrets: {
      password: 'none',
      sshPassword: 'none',
      x509CertificatePassphrase: 'none',
      awsSecretAccessKey: 'none',
      awsSessionToken: 'none'
    },
    clearSecret: vi.fn(),
    undoClearSecret: vi.fn(),
    staleSave: false,
    reloadProfile: vi.fn(),
    reloading: false,
    profileDeleted: false,
    activeTab: 'general',
    setActiveTab: vi.fn(),
    securityActive: false,
    advancedActive: false,
    generalHasError: false,
    name: 'Local',
    setName: vi.fn(),
    color: '#22c55e',
    setColor: vi.fn(),
    connectionMode: 'uri',
    setConnectionMode: vi.fn(),
    switchToUriMode: vi.fn(),
    uri: 'mongodb://localhost:27017/shop',
    setUri: vi.fn(),
    errors: {},
    host: 'localhost',
    setHost: vi.fn(),
    port: 27017,
    setPort: vi.fn(),
    srvMode: false,
    setSrvMode: vi.fn(),
    defaultDatabase: 'shop',
    setDefaultDatabase: vi.fn(),
    authMethod: 'none',
    setAuthMethod: vi.fn(),
    username: 'mongo',
    setUsername: vi.fn(),
    password: 'secret',
    setPassword: vi.fn(),
    authSource: 'admin',
    setAuthSource: vi.fn(),
    savePassword: true,
    uriHasPassword: false,
    setSavePassword: vi.fn(),
    x509CertificatePath: '/client.pem',
    setX509CertificatePath: vi.fn(),
    x509Passphrase: 'passphrase',
    setX509Passphrase: vi.fn(),
    browseX509Certificate: vi.fn(),
    ldapUsername: 'user@example.com',
    setLDAPUsername: vi.fn(),
    kerberosServiceName: 'mongodb',
    setKerberosServiceName: vi.fn(),
    kerberosCredentialCache: '/tmp/cache',
    kerberosCanonicalizeHostName: 'default',
    setKerberosCanonicalizeHostName: () => {},
    setKerberosCredentialCache: vi.fn(),
    browseKerberosCredentialCache: vi.fn(),
    awsAccessKeyId: 'AKIA',
    setAwsAccessKeyId: vi.fn(),
    awsSecretAccessKey: 'aws-secret',
    setAwsSecretAccessKey: vi.fn(),
    awsSessionToken: 'token',
    setAwsSessionToken: vi.fn(),
    oidc: {
      redirectUri: '',
      setRedirectUri: vi.fn(),
      redirectUriProblem: null,
      trustServer: false,
      setTrustServer: vi.fn(),
      serverNeedsTrust: false,
      staySignedIn: true,
      setStaySignedIn: vi.fn()
    },
    uriUsesOidc: false,
    uriProblem: null,
    signIn: { waitingAt: null, openPageAgain: vi.fn(), endedMessage: null },
    dismissable: true,
    sshEnabled: false,
    setSshEnabled: vi.fn(),
    sshHost: 'jump.example.com',
    setSshHost: vi.fn(),
    sshPort: 22,
    setSshPort: vi.fn(),
    sshUsername: 'ssh-user',
    setSshUsername: vi.fn(),
    sshAuthMethod: 'password',
    setSshAuthMethod: vi.fn(),
    sshPassword: 'ssh-secret',
    setSshPassword: vi.fn(),
    sshPrivateKeyPath: '/id_rsa',
    setSshPrivateKeyPath: vi.fn(),
    browseSSHPrivateKey: vi.fn(),
    recordedHostKey: null,
    forgetHostKey: vi.fn(),
    sslEnabled: false,
    setSslEnabled: vi.fn(),
    allowInvalidCertificates: false,
    setAllowInvalidCertificates: vi.fn(),
    caCertificatePath: '/ca.pem',
    setCaCertificatePath: vi.fn(),
    browseCACertificate: vi.fn(),
    timeoutMs: 30_000,
    setTimeoutSeconds: vi.fn(),
    resultCap: 1000,
    setResultCap: vi.fn(),
    autoExplain: false,
    setAutoExplain: vi.fn(),
    autoRunOnOpen: false,
    setAutoRunOnOpen: vi.fn(),
    stageEdits: false,
    setStageEdits: vi.fn(),
    autoSchemaAnalysis: 'default',
    storeResultDocs: 'default',
    setStoreResultDocs: vi.fn(),
    setAutoSchemaAnalysis: vi.fn(),
    schemaSampleSize: 'default',
    setSchemaSampleSize: vi.fn(),
    connectionType: 'direct',
    setConnectionType: vi.fn(),
    replicaSetName: 'rs0',
    setReplicaSetName: vi.fn(),
    readPreference: 'primary',
    setReadPreference: vi.fn(),
    writeProtectionEnabled: false,
    setWriteProtectionEnabled: vi.fn(),
    protectedDatabases: [],
    setProtectedDatabases: vi.fn(),
    protectedCollections: [],
    setProtectedCollections: vi.fn(),
    newProtectedDbInput: '',
    setNewProtectedDbInput: vi.fn(),
    newProtectedCollInput: '',
    setNewProtectedCollInput: vi.fn(),
    protectedDbAutocompleteOptions: [{ value: 'admin', label: 'admin' }],
    protectedCollAutocompleteOptions: [{ value: 'users', label: 'users' }],
    protectedCollectionDatabases: {},
    treeFilter: fakeTreeFilterEditor('mongodb'),
    collectionFilterMode: 'ignore',
    setCollectionFilterMode: vi.fn(),
    filteredCollections: [],
    setFilteredCollections: vi.fn(),
    newCollectionInput: '',
    setNewCollectionInput: vi.fn(),
    collectionAutocompleteOptions: [{ value: 'orders', label: 'orders' }],
    handleSubmit: vi.fn((event) => event.preventDefault()),
    handleTestConnection: vi.fn(),
    handleCancelRequest: vi.fn(),
    handleCancel: vi.fn(),
    applyParsedUri: vi.fn(),
    buildUriFromForm: vi.fn(() => 'mongodb://built'),
    setTestStatus: vi.fn(),
    setErrors: fn,
    testStatus: 'idle',
    isLoading: false,
    ...overrides
  };
}

describe('ConnectionModalView', () => {
  beforeEach(() => {
    probes.selects.length = 0;
    probes.autocompletes.length = 0;
    vi.useRealTimers();
  });

  it('edits URI mode, parses pasted URIs, and runs the main actions', () => {
    vi.useFakeTimers();
    const controller = makeController();
    render(<ConnectionModalView controller={controller} />);

    expect(screen.getByRole('dialog', { name: 'Create Connection' })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('connection-name-input'), {
      target: { value: 'Production' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Color/ }));
    const uri = screen.getByTestId('connection-uri-input');
    fireEvent.change(uri, { target: { value: 'mongodb://changed' } });
    fireEvent.focus(uri);
    fireEvent.blur(uri);
    fireEvent.paste(uri, {
      clipboardData: { getData: () => 'mongodb+srv://cluster.example.com' }
    });
    act(() => vi.runAllTimers());
    fireEvent.click(screen.getByTestId('connection-mode-form'));
    fireEvent.click(screen.getByTestId('connection-tab-advanced'));
    fireEvent.click(screen.getByTestId('connection-test-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.submit(screen.getByTestId('connection-modal'));

    expect(controller.setName).toHaveBeenCalledWith('Production');
    expect(controller.setColor).toHaveBeenCalled();
    expect(controller.setUri).toHaveBeenCalledWith('mongodb://changed');
    expect(controller.applyParsedUri).toHaveBeenCalledWith('mongodb+srv://cluster.example.com');
    expect(controller.applyParsedUri).toHaveBeenCalledWith(controller.uri);
    expect(controller.setConnectionMode).toHaveBeenCalledWith('form');
    expect(controller.setActiveTab).toHaveBeenCalledWith('advanced');
    expect(controller.handleTestConnection).toHaveBeenCalledOnce();
    expect(controller.handleCancel).toHaveBeenCalledOnce();
    expect(controller.handleSubmit).toHaveBeenCalledOnce();
  });

  it('builds a URI when leaving form mode and edits standard authentication fields', () => {
    const controller = makeController({
      connectionMode: 'form',
      authMethod: 'username-password'
    });
    render(<ConnectionModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('connection-mode-uri'));
    fireEvent.click(screen.getByLabelText(/SRV record/));
    fireEvent.change(screen.getByTestId('connection-host-input'), {
      target: { value: 'db.local' }
    });
    fireEvent.change(screen.getByTestId('connection-port-input'), { target: { value: '27018' } });
    fireEvent.change(screen.getByTestId('connection-database-input'), {
      target: { value: 'sales' }
    });
    fireEvent.change(screen.getByTestId('connection-username-input'), {
      target: { value: 'alice' }
    });
    fireEvent.change(screen.getByTestId('connection-password-input'), { target: { value: 'pw' } });
    fireEvent.change(screen.getByPlaceholderText('admin'), { target: { value: 'users' } });
    fireEvent.change(screen.getByTestId('connection-auth-method'), { target: { value: 'x509' } });

    // The switch is the controller's: it has to ask before dropping a credential a URI cannot
    // describe, so the view does not set the uri and the mode itself.
    expect(controller.switchToUriMode).toHaveBeenCalled();
    expect(controller.setUri).not.toHaveBeenCalled();
    expect(controller.setConnectionMode).not.toHaveBeenCalledWith('uri');
    expect(controller.setSrvMode).toHaveBeenCalledWith(true);
    expect(controller.setHost).toHaveBeenCalledWith('db.local');
    expect(controller.setPort).toHaveBeenCalledWith(27018);
    expect(controller.setDefaultDatabase).toHaveBeenCalledWith('sales');
    expect(controller.setUsername).toHaveBeenCalledWith('alice');
    expect(controller.setPassword).toHaveBeenCalledWith('pw');
    expect(controller.setAuthSource).toHaveBeenCalledWith('users');
    expect(controller.setAuthMethod).toHaveBeenCalledWith('x509');
    expect(controller.setTestStatus).toHaveBeenCalledWith('idle');
  });

  /**
   * URI mode's half of the same control. `usesCredentials` is false in that mode, so `savePassword`
   * would go out as `undefined`, which the repository reads as "no opinion", leaving no gesture
   * that means "forget this password": deleting `:password` from the string is preserved on
   * purpose.
   */
  it.each([
    ['a URI or a stored password', true, true],
    ['neither', false, false]
  ] as const)('offers "Save password" in URI mode when there is %s', (_label, has, offered) => {
    const controller = makeController({ connectionMode: 'uri', uriHasPassword: has });
    render(<ConnectionModalView controller={controller} />);

    const checkbox = screen.queryByTestId('connection-save-password');
    if (!offered) {
      expect(checkbox).toBeNull();
      return;
    }
    expect(checkbox).not.toBeNull();
    fireEvent.click(checkbox as HTMLElement);
    expect(controller.setSavePassword).toHaveBeenCalled();
  });

  it.each([
    ['username-password', true],
    ['scram-sha-1', true],
    ['scram-sha-256', true],
    ['x509', false],
    ['kerberos', false],
    ['aws-iam', false],
    ['none', false]
  ] as const)('offers "Save password" for %s: %s', (authMethod, offered) => {
    // Only where there IS a password to withhold. Offering it under x.509 or Kerberos would be a
    // checkbox that changes nothing — and `buildConnectionData` sends `savePassword: undefined`
    // for those methods anyway, so the two would disagree.
    const controller = makeController({ connectionMode: 'form', authMethod });
    render(<ConnectionModalView controller={controller} />);

    const checkbox = screen.queryByTestId('connection-save-password');
    if (!offered) {
      expect(checkbox).toBeNull();
      return;
    }
    expect(checkbox).not.toBeNull();
    fireEvent.click(checkbox as HTMLElement);
    expect(controller.setSavePassword).toHaveBeenCalled();
  });

  it.each([
    ['x509', '/path/to/client.pem'],
    ['ldap', 'user@example.com'],
    ['kerberos', 'user@EXAMPLE.COM'],
    ['aws-iam', 'AKIAIOSFODNN7EXAMPLE']
  ] as const)('renders and edits the %s enterprise form', (authMethod, placeholder) => {
    const controller = makeController({
      connectionMode: 'form',
      authMethod
    });
    render(<ConnectionModalView controller={controller} />);

    const input = screen.getByPlaceholderText(placeholder);
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.change(screen.getByTestId('connection-auth-method'), { target: { value: 'none' } });
    expect(controller.setAuthMethod).toHaveBeenCalledWith('none');

    if (authMethod === 'x509') {
      fireEvent.click(screen.getByRole('button', { name: 'Browse /path/to/client.pem' }));
      fireEvent.change(screen.getByPlaceholderText('Enter passphrase if required'), {
        target: { value: 'new-pass' }
      });
      expect(controller.browseX509Certificate).toHaveBeenCalledOnce();
      expect(controller.setX509Passphrase).toHaveBeenCalledWith('new-pass');
    }
    if (authMethod === 'kerberos') {
      fireEvent.change(screen.getByPlaceholderText('mongodb'), { target: { value: 'service' } });
      fireEvent.click(screen.getByRole('button', { name: 'Browse /tmp/krb5cc_1000' }));
      expect(controller.setKerberosServiceName).toHaveBeenCalledWith('service');
      expect(controller.browseKerberosCredentialCache).toHaveBeenCalledOnce();
    }
    if (authMethod === 'aws-iam') {
      fireEvent.change(screen.getByPlaceholderText('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), {
        target: { value: 'secret-2' }
      });
      fireEvent.change(screen.getByPlaceholderText('Leave empty for permanent credentials'), {
        target: { value: 'token-2' }
      });
      expect(controller.setAwsSecretAccessKey).toHaveBeenCalledWith('secret-2');
      expect(controller.setAwsSessionToken).toHaveBeenCalledWith('token-2');
    }
  });

  it('edits SSH and TLS settings for both SSH authentication modes', () => {
    const controller = makeController({
      activeTab: 'security',
      sshEnabled: true,
      sslEnabled: true,
      allowInvalidCertificates: true
    });
    const { rerender } = render(<ConnectionModalView controller={controller} />);

    fireEvent.click(screen.getByLabelText(/Enable SSH tunnel/));
    fireEvent.change(screen.getByPlaceholderText('ssh.example.com'), {
      target: { value: 'jump-2' }
    });
    fireEvent.change(screen.getByPlaceholderText('22'), { target: { value: '2222' } });
    fireEvent.change(screen.getByPlaceholderText('ssh_user'), { target: { value: 'root' } });
    fireEvent.change(screen.getByDisplayValue('Password Authentication'), {
      target: { value: 'privateKey' }
    });
    fireEvent.click(screen.getByLabelText(/Enable SSL\/TLS/));
    fireEvent.click(screen.getByLabelText(/Allow invalid SSL/));
    fireEvent.change(screen.getByPlaceholderText('/path/to/ca.pem'), {
      target: { value: '/new-ca.pem' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse /path/to/ca.pem' }));

    expect(controller.setSshEnabled).toHaveBeenCalledWith(false);
    expect(controller.setSshHost).toHaveBeenCalledWith('jump-2');
    expect(controller.setSshPort).toHaveBeenCalledWith(2222);
    expect(controller.setSshUsername).toHaveBeenCalledWith('root');
    expect(controller.setSshAuthMethod).toHaveBeenCalledWith('privateKey');
    expect(controller.setSslEnabled).toHaveBeenCalledWith(false);
    expect(controller.setAllowInvalidCertificates).toHaveBeenCalledWith(false);
    expect(controller.setCaCertificatePath).toHaveBeenCalledWith('/new-ca.pem');
    expect(controller.browseCACertificate).toHaveBeenCalledOnce();

    const privateKeyController = makeController({
      activeTab: 'security',
      sshEnabled: true,
      sshAuthMethod: 'privateKey'
    });
    rerender(<ConnectionModalView controller={privateKeyController} />);
    fireEvent.change(screen.getByPlaceholderText('~/.ssh/id_rsa'), {
      target: { value: '/new-key' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse ~/.ssh/id_rsa' }));
    expect(privateKeyController.setSshPrivateKeyPath).toHaveBeenCalledWith('/new-key');
    expect(privateKeyController.browseSSHPrivateKey).toHaveBeenCalledOnce();
  });

  it('shows the recorded SSH host key in edit mode, with Forget', () => {
    const controller = makeController({
      mode: 'edit',
      activeTab: 'security',
      sshEnabled: true,
      recordedHostKey: { keyType: 'ssh-ed25519', sha256: 'SHA256:abc' }
    });
    const { rerender } = render(<ConnectionModalView controller={controller} />);
    expect(screen.getByText('Host key')).toBeTruthy();
    expect(screen.getByTitle('ssh-ed25519 SHA256:abc').textContent).toBe('ssh-ed25519 SHA256:abc');
    // The stubbed FormField is a <label>, which renames the button inside it; find it by text.
    fireEvent.click(screen.getByText('Forget'));
    expect(controller.forgetHostKey).toHaveBeenCalledOnce();

    rerender(
      <ConnectionModalView
        controller={makeController({ mode: 'edit', activeTab: 'security', sshEnabled: true })}
      />
    );
    expect(
      screen.getByText('No host key recorded. The next connection asks you to trust it.')
    ).toBeTruthy();
    expect(screen.queryByText('Forget')).toBeNull();

    rerender(
      <ConnectionModalView
        controller={makeController({ mode: 'add', activeTab: 'security', sshEnabled: true })}
      />
    );
    expect(screen.queryByText('Host key')).toBeNull();
  });

  it('clamps advanced query settings and edits replica-set choices', () => {
    const controller = makeController({
      activeTab: 'advanced',
      connectionType: 'replica-set',
      autoExplain: true,
      autoRunOnOpen: true
    });
    render(<ConnectionModalView controller={controller} />);

    const seconds = screen.getByDisplayValue('30');
    fireEvent.change(seconds, { target: { value: '5000' } });
    fireEvent.change(screen.getByDisplayValue('1000'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText(/Auto-explain/));
    fireEvent.click(screen.getByLabelText(/Auto-run on open/));
    act(() => probes.selects.find((select) => select.value === 'default')?.onChange('on'));
    act(() => probes.selects.filter((select) => select.value === 'default')[1]?.onChange('500'));
    act(() => probes.selects.find((select) => select.value === 'replica-set')?.onChange('direct'));
    fireEvent.change(screen.getByPlaceholderText('rs0'), { target: { value: 'rs1' } });
    act(() => probes.selects.find((select) => select.value === 'primary')?.onChange('nearest'));

    // The raw field value, not 3_600_000: the seconds-to-ms rule and its 1-3600 bounds live in the
    // controller (`timeoutMsFromSecondsInput`, tested in `connectionModal.helpers.client.test.ts`).
    expect(controller.setTimeoutSeconds).toHaveBeenCalledWith('5000');
    expect(controller.setResultCap).toHaveBeenCalledWith(undefined);
    expect(controller.setAutoExplain).toHaveBeenCalledWith(false);
    expect(controller.setAutoRunOnOpen).toHaveBeenCalledWith(false);
    expect(controller.setAutoSchemaAnalysis).toHaveBeenCalledWith('on');
    expect(controller.setSchemaSampleSize).toHaveBeenCalledWith(500);
    expect(controller.setConnectionType).toHaveBeenCalledWith('direct');
    expect(controller.setReplicaSetName).toHaveBeenCalledWith('rs1');
    expect(controller.setReadPreference).toHaveBeenCalledWith('nearest');
  });

  it('shows the Stage edits checkbox, off by default, and turns it on', () => {
    const controller = makeController({ activeTab: 'advanced', stageEdits: false });
    render(<ConnectionModalView controller={controller} />);
    const box = screen.getByLabelText(/Stage edits and write them on Apply/);
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(controller.setStageEdits).toHaveBeenCalledWith(true);
  });

  it('manages write protection and the every-database collection rule without duplicates', () => {
    const controller = makeController({
      activeTab: 'advanced',
      writeProtectionEnabled: true,
      protectedDatabases: ['admin'],
      protectedCollections: ['users'],
      // The cached databases that hold each protected collection.
      protectedCollectionDatabases: { users: ['admin'] },
      filteredCollections: ['audit']
    });
    render(<ConnectionModalView controller={controller} />);
    // The chip names the databases that hold the collection.
    expect(screen.getByText('(admin)')).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/Confirm every write/));
    fireEvent.change(screen.getByPlaceholderText('Type to add a database...'), {
      target: { value: 'adm' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Protected Databases' }));
    fireEvent.click(screen.getByRole('button', { name: 'Protected Collections' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove admin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from list' }));
    // A `<summary>`, not a button: the section is a `Disclosure`, and its open state is the
    // element's own rather than a controller signal. Opened so the filtering controls below are
    // reachable.
    fireEvent.click(screen.getByText('What the Tree Shows'));
    // The every-database rule opens by itself while it holds a name.
    fireEvent.click(screen.getByRole('button', { name: 'Remove audit' }));
    const everyDatabase = probes.selects.find((select) =>
      select.options?.some((option) => option.label === 'Hidden in every database')
    );
    act(() => everyDatabase!.onChange('allow'));

    expect(controller.setWriteProtectionEnabled).toHaveBeenCalledWith(false);
    expect(controller.setNewProtectedDbInput).toHaveBeenCalledWith('adm');
    expect(controller.setProtectedDatabases).toHaveBeenCalledWith([]);
    expect(controller.setProtectedCollections).toHaveBeenCalledWith([]);
    expect(controller.setFilteredCollections).toHaveBeenCalledWith([]);
    expect(controller.setCollectionFilterMode).toHaveBeenCalledWith('allow');
  });

  it("names the every-database rule's mode in its summary, also while it is empty", () => {
    const { rerender } = render(
      <ConnectionModalView
        controller={makeController({ filteredCollections: [], collectionFilterMode: 'ignore' })}
      />
    );
    fireEvent.click(screen.getByText('What the Tree Shows'));
    expect(screen.getByText('Collections hidden in every database')).toBeTruthy();

    rerender(
      <ConnectionModalView
        controller={makeController({
          filteredCollections: ['orders', 'users'],
          collectionFilterMode: 'allow'
        })}
      />
    );
    expect(screen.getByText('Collections shown in every database (2)')).toBeTruthy();
  });

  it("gives a row the every-database rule hides the words of the rule's mode", () => {
    expect(everyDatabaseWords('ignore').link).toBe('hidden in every database');
    expect(everyDatabaseWords('allow').link).toBe('not shown in every database');
    // The row's title names the section's summary, so the user finds the list it points to.
    for (const mode of ['ignore', 'allow'] as const) {
      expect(everyDatabaseWords(mode).title).toContain(`"${everyDatabaseWords(mode).summary}"`);
    }
  });

  it('switches the footer between testing, success, and failure states', () => {
    const handleCancelRequest = vi.fn();
    const { rerender } = render(
      <ConnectionModalView
        controller={makeController({ testStatus: 'testing', handleCancelRequest })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(handleCancelRequest).toHaveBeenCalledOnce();

    rerender(
      <ConnectionModalView controller={makeController({ mode: 'edit', testStatus: 'success' })} />
    );
    expect(screen.getByTestId('connection-test-status')).toHaveTextContent('Connection Successful');
    expect(screen.getByTestId('connection-save-btn')).toHaveTextContent('Save Changes');

    rerender(<ConnectionModalView controller={makeController({ testStatus: 'error' })} />);
    expect(screen.getByTestId('connection-test-status')).toHaveTextContent('Connection Failed');
  });
});

/**
 * The MongoDB connection modal has no engine or provider choice, so no select with one option,
 * and no PostgreSQL control. The case renders each tab in add and edit mode, with the variants
 * that show more controls, and reads every text, label, placeholder, test ID and select option.
 */
describe('ConnectionModalView — no engine choice and no PostgreSQL control', () => {
  const VARIANTS: Array<Partial<ConnectionModalController>> = [
    { activeTab: 'general', connectionMode: 'uri' },
    ...(
      [
        'none',
        'username-password',
        'scram-sha-1',
        'scram-sha-256',
        'x509',
        'kerberos',
        'ldap',
        'aws-iam'
      ] as const
    ).map((authMethod) => ({
      activeTab: 'general' as const,
      connectionMode: 'form' as const,
      authMethod
    })),
    { activeTab: 'security', sshEnabled: true, sslEnabled: true, sshAuthMethod: 'password' },
    { activeTab: 'security', sshEnabled: true, sslEnabled: true, sshAuthMethod: 'privateKey' },
    {
      activeTab: 'advanced',
      connectionType: 'replica-set',
      writeProtectionEnabled: true,
      collectionFilterMode: 'allow'
    }
  ];

  /** Every text a user or a screen reader meets in the rendered modal. */
  function textsOf(root: HTMLElement): string[] {
    const texts = [root.textContent ?? ''];
    for (const element of root.querySelectorAll('*')) {
      for (const name of [
        'aria-label',
        'placeholder',
        'title',
        'data-testid',
        'data-description',
        'value'
      ]) {
        const value = element.getAttribute(name);
        if (value) texts.push(value);
      }
    }
    return texts;
  }

  const ENGINE_WORDS =
    /postgres|\bpg\b|\bsql\b|mysql|sqlite|\bengine\b|\bprovider\b|database type/i;

  beforeEach(() => {
    probes.selects.length = 0;
  });

  it.each(['add', 'edit'] as const)(
    'has no engine or provider choice and no PostgreSQL control in %s mode',
    (mode) => {
      const named: string[] = [];
      for (const variant of VARIANTS) {
        const { container, unmount } = render(
          <ConnectionModalView controller={makeController({ mode, ...variant })} />
        );
        named.push(...textsOf(container).filter((text) => ENGINE_WORDS.test(text)));
        unmount();
      }
      expect(named).toEqual([]);

      // No select offers one choice, and no select offers an engine.
      expect(probes.selects.length).toBeGreaterThan(5);
      const oneOption = probes.selects.filter((select) => select.options.length < 2);
      expect(oneOption.map((select) => select['data-testid'] ?? select.value)).toEqual([]);
      const engineOptions = probes.selects.flatMap((select) =>
        select.options.filter(
          (option) =>
            ENGINE_WORDS.test(option.label) ||
            ENGINE_WORDS.test(option.value) ||
            /^mongo(db)?$/i.test(option.value)
        )
      );
      expect(engineOptions).toEqual([]);
    }
  );
});

describe('ConnectionModalView — the stored secrets and a stale save', () => {
  const formAuth = {
    connectionMode: 'form',
    authMethod: 'username-password',
    password: ''
  } as const;
  const withPassword = (state: ConnectionModalController['secrets']['password']) =>
    makeController({
      ...formAuth,
      secrets: {
        password: state,
        sshPassword: 'none',
        x509CertificatePassphrase: 'none',
        awsSecretAccessKey: 'none',
        awsSessionToken: 'none'
      }
    });

  it.each([
    ['stored', 'Saved. Type a new value to replace it.'],
    ['session', 'Held for this session only. Type a new value to replace it.'],
    ['unreadable', 'Saved, but this launch cannot read it. Type a new value to replace it.']
  ] as const)('an empty box over a %s password says so and offers Clear', (state, text) => {
    const controller = withPassword(state);
    render(<ConnectionModalView controller={controller} />);

    const box = screen.getByTestId('connection-password-input') as HTMLInputElement;
    expect(box.value).toBe('');
    expect(box.placeholder).toBe(text);
    expect(box.disabled).toBe(false);
    fireEvent.click(screen.getByText('Clear'));
    expect(controller.clearSecret).toHaveBeenCalledWith('password');
  });

  it('a cleared password says it goes on save, and Undo brings it back', () => {
    const controller = withPassword('cleared');
    render(<ConnectionModalView controller={controller} />);

    const box = screen.getByTestId('connection-password-input') as HTMLInputElement;
    expect(box.placeholder).toBe('Removed when you save.');
    expect(box.disabled).toBe(true);
    fireEvent.click(screen.getByText('Undo'));
    expect(controller.undoClearSecret).toHaveBeenCalledWith('password');
  });

  it('nothing stored: the old placeholder and no Clear', () => {
    render(<ConnectionModalView controller={withPassword('none')} />);
    expect((screen.getByTestId('connection-password-input') as HTMLInputElement).placeholder).toBe(
      '••••••••'
    );
    expect(screen.queryByText('Clear')).toBeNull();
  });

  it('URI mode says a saved password goes with the string, with Clear', () => {
    const controller = makeController({
      connectionMode: 'uri',
      secrets: {
        password: 'stored',
        sshPassword: 'none',
        x509CertificatePassphrase: 'none',
        awsSecretAccessKey: 'none',
        awsSessionToken: 'none'
      }
    });
    render(<ConnectionModalView controller={controller} />);

    expect(screen.getByTestId('connection-uri-password-state').textContent).toContain(
      'The saved password is used with this connection string.'
    );
    fireEvent.click(screen.getByText('Clear'));
    expect(controller.clearSecret).toHaveBeenCalledWith('password');
  });

  it('URI mode says nothing when no password is stored', () => {
    render(<ConnectionModalView controller={makeController({ connectionMode: 'uri' })} />);
    expect(screen.queryByTestId('connection-uri-password-state')).toBeNull();
  });

  it('a stale save shows the message and Reload; nothing before one', () => {
    const { unmount } = render(<ConnectionModalView controller={makeController()} />);
    expect(screen.queryByTestId('connection-stale-save')).toBeNull();
    unmount();

    const controller = makeController({ staleSave: true });
    render(<ConnectionModalView controller={controller} />);
    expect(screen.getByTestId('connection-stale-save').textContent).toContain(
      'This connection changed in another window.'
    );
    fireEvent.click(screen.getByTestId('connection-reload'));
    expect(controller.reloadProfile).toHaveBeenCalledOnce();
  });

  it('the messages are alerts a screen reader announces', () => {
    render(<ConnectionModalView controller={makeController({ staleSave: true })} />);
    // The wrapper, not the mocked box, carries the role in the real view.
    expect(screen.getByTestId('connection-stale-save').parentElement?.getAttribute('role')).toBe(
      'alert'
    );
  });

  it('a deleted profile says so and turns Save off', () => {
    render(<ConnectionModalView controller={makeController({ profileDeleted: true })} />);
    expect(screen.getByTestId('connection-profile-deleted').textContent).toContain(
      'This connection was deleted in another window.'
    );
    expect((screen.getByTestId('connection-save-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('each Clear names its field', () => {
    render(<ConnectionModalView controller={withPassword('stored')} />);
    expect(screen.getByText('Clear').getAttribute('aria-label')).toBe('Clear Password');
  });

  it('URI mode says a password in the string replaces the saved one', () => {
    const controller = makeController({
      connectionMode: 'uri',
      uri: 'mongodb://app:typed@h:27017',
      secrets: {
        password: 'stored',
        sshPassword: 'none',
        x509CertificatePassphrase: 'none',
        awsSecretAccessKey: 'none',
        awsSessionToken: 'none'
      }
    });
    render(<ConnectionModalView controller={controller} />);
    expect(screen.getByTestId('connection-uri-password-state').textContent).toContain(
      'The password in the string replaces the saved one.'
    );
  });

  it('Reload is off while a reload runs', () => {
    render(
      <ConnectionModalView controller={makeController({ staleSave: true, reloading: true })} />
    );
    expect((screen.getByTestId('connection-reload') as HTMLButtonElement).disabled).toBe(true);
  });
});
