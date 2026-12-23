/**
 * The words of a SQL engine's connection form: the TLS modes with what
 * each one checks, the Paste URL hint, and the SSH line. The form's views are PostgreSQL's views
 * for every SQL engine; this table is the only place their words differ.
 */
import type { SqlFormEngine } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.draft';

export interface SqlFormTexts {
  tlsModes: { value: string; label: string; description: string }[];
  pasteDescription: string;
  pastePlaceholder: string;
  sshDescription: string;
  /** The CA field's line: what happens with no file. */
  caDescription: string;
}

const POSTGRESQL: SqlFormTexts = {
  tlsModes: [
    {
      value: 'verify-full',
      label: 'Verify full',
      description: 'Encrypts the connection, and checks the certificate chain and the host name.'
    },
    {
      value: 'require',
      label: 'Require',
      description:
        'Encrypts the connection, but does not check the certificate. A server that pretends to be this one is not detected.'
    },
    {
      value: 'disable',
      label: 'Disable',
      description: 'No encryption. Use it only for a server on this computer or a trusted network.'
    }
  ],
  pasteDescription: 'postgresql:// or postgres://. The fields below take its values.',
  pastePlaceholder: 'postgresql://user@host:5432/database',
  sshDescription:
    "Reach PostgreSQL through an SSH server, for a database that is not exposed directly. TLS still checks the database host's name.",
  caDescription:
    'Optional. With no file, Monghoul trusts the public certificate authorities it ships with, not the store of your operating system. For a server with a private CA, choose its CA file.'
};

const CLICKHOUSE: SqlFormTexts = {
  tlsModes: [
    {
      value: 'verify-system',
      label: 'Verify with system CAs',
      description:
        'HTTPS. Checks the certificate chain against the public certificate authorities and the host name.'
    },
    {
      value: 'verify-ca',
      label: 'Verify with a CA file',
      description:
        'HTTPS. Checks the certificate chain against the CA file you choose, and the host name.'
    },
    {
      value: 'disable',
      label: 'Disable',
      description: 'Plain HTTP. Use it only for a server on this computer or a trusted network.'
    }
  ],
  pasteDescription: 'clickhouse://, http:// or https://. The fields below take its values.',
  pastePlaceholder: 'https://user@host:8443/database',
  sshDescription:
    "Reach ClickHouse through an SSH server, for a server that is not exposed directly. TLS still checks the server host's name.",
  caDescription: "The CA that signed the server's certificate, such as a private CA."
};

/** The form's words for an engine; an absent engine is PostgreSQL's (`SqlFormModel.engine`). */
export function sqlFormTexts(engine: SqlFormEngine | undefined): SqlFormTexts {
  return engine?.providerId === 'clickhouse' ? CLICKHOUSE : POSTGRESQL;
}
