/**
 * The request text that the Operation Logs row of a generated write keeps. A staged MongoDB apply
 * at the draft's limits (100 changes, 4 MiB of values) is a script of some megabytes, so the row
 * keeps the first 64 KiB and says how long the code was. The confirm digest and the run take the
 * whole code.
 */

/** The most bytes of code a generated write's log row keeps. */
export const LOGGED_REQUEST_TEXT_BYTES = 64 * 1024;

/** The code as the log row keeps it: whole, or its first bytes and a tail that says it was cut. */
export function loggedRequestText(code: string, limit = LOGGED_REQUEST_TEXT_BYTES): string {
  const bytes = Buffer.byteLength(code, 'utf8');
  if (bytes <= limit) return code;
  // A cut inside a character leaves a replacement character: it goes.
  const head = Buffer.from(code, 'utf8').subarray(0, limit).toString('utf8').replace(/�+$/, '');
  return `${head}\n... (cut, ${bytes} bytes in all)`;
}
