/**
 * The rules a SQL engine's config schema shares: text with no NUL character, a
 * trimmed host, and the SSH tunnel's fields with a recorded host key. PostgreSQL's and
 * ClickHouse's config schemas take them.
 */
import z from 'zod';

const NUL = '\u0000';

/** Text that is not empty and holds no NUL character. */
export const text = () =>
  z
    .string()
    .min(1)
    .refine((value) => !value.includes(NUL), 'must not contain a NUL character');

/** A host name or address: trimmed, then not empty and with no NUL character. */
export const host = () =>
  z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes(NUL), 'must not contain a NUL character');

const hostKeySchema = z.strictObject({
  keyType: text(),
  // `SHA256:` and the unpadded base64 of 32 bytes, as `hostKeyOf` writes it.
  sha256: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/)
});

/** The SSH fields of both auth methods. */
const sshFields = {
  host: host(),
  port: z.number().int().min(1).max(65_535),
  username: text(),
  hostKey: hostKeySchema.optional()
};

/** A private key path only with the private key method, and always with it. */
export const sshSchema = z.discriminatedUnion('authMethod', [
  z.strictObject({ ...sshFields, authMethod: z.literal('password') }),
  z.strictObject({ ...sshFields, authMethod: z.literal('privateKey'), privateKeyPath: text() })
]);
