/**
 * The AAD of each connection secret: table, column, field and row, so a ciphertext cannot be moved
 * to another field or row. A leaf module, so the codec and the profile write share it without an
 * import ring.
 */
import { secretAAD } from '../platform/secrets/fieldEncryption';

const AUTH_COLUMN = 'auth_config';
const SSH_COLUMN = 'ssh_config';

/** The AAD of one secret field in `auth_config`. */
export function authAAD(field: string, id: string): string {
  return secretAAD('connections', AUTH_COLUMN, field, id);
}

/** The AAD of the SSH password in `ssh_config`. */
export function sshPasswordAAD(id: string): string {
  return secretAAD('connections', SSH_COLUMN, 'password', id);
}
