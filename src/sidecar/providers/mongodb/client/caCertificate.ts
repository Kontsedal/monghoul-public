import { accessSync, constants } from 'node:fs';

/**
 * Is the custom CA certificate readable?
 *
 * `tlsCAFile` is a PATH the driver opens itself, so a wrong one is not a problem until the TLS
 * handshake, where it arrives as an opaque driver error naming neither the file nor the setting.
 *
 * `accessSync` rather than `readFileSync`: the question is whether the driver will be able to
 * open it, and a CA bundle can be large enough that reading it to find out is wasteful. This runs
 * once per client creation, not per operation.
 */
export function assertReadableCaCertificate(path: string): void {
  try {
    accessSync(path, constants.R_OK);
  } catch {
    throw new Error(`CA certificate file not found or not readable: ${path}`);
  }
}
