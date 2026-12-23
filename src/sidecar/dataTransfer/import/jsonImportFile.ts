import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';

/**
 * Reading a JSON import into memory, with the guard that keeps it from taking the sidecar down.
 * This is the fallback path: ordinary dumps stream through `jsonValueStream.ts`, and only the
 * shapes it will not guess at (a top-level scalar, an array of scalars, an unknown first byte) are
 * read whole, at about ten times the file size in memory.
 *
 * `documentSource.ts` reads through it, so a 2 GB file cannot kill the sidecar with no message. A `.gz` is measured after inflating, as bytes arrive, because a
 * 40 MB `.gz` can inflate past a gigabyte.
 */

/**
 * 500 MB, and it is a memory ceiling rather than a policy one: V8's maximum string length is
 * roughly 512 MB, so a larger file cannot become a single string on this runtime.
 */
export const MAX_JSON_IMPORT_BYTES = 500 * 1024 * 1024;

function formatMB(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/**
 * The message names both numbers and says what to do instead. It does not suggest NDJSON, which
 * goes through the same whole-file read and would hit the same error.
 */
function tooLarge(bytes: number, maxBytes: number, inflated: boolean): Error {
  const what = inflated ? `${formatMB(bytes)} inflated` : formatMB(bytes);
  return new Error(
    `File too large for JSON import: ${what} exceeds the ${formatMB(maxBytes)} limit. ` +
      'A JSON import is read into memory whole — split the file into smaller ones, or import ' +
      'CSV instead, which is streamed.'
  );
}

/** Inflate a `.gz`, aborting as soon as the inflated bytes cross `maxBytes`. */
async function readGzipped(filePath: string, maxBytes: number): Promise<string> {
  const source = createReadStream(filePath);
  const gunzip = createGunzip();
  const chunks: Buffer[] = [];
  let inflated = 0;

  await new Promise<void>((resolve, reject) => {
    gunzip.on('data', (chunk: Buffer) => {
      inflated += chunk.length;
      if (inflated > maxBytes) {
        // Tear the read down rather than letting it finish into a buffer we have already
        // decided not to keep. Both `destroy()` calls emit their own errors afterwards; the
        // promise has settled by then, so they are ignored.
        source.destroy();
        gunzip.destroy();
        reject(tooLarge(inflated, maxBytes, true));
        return;
      }
      chunks.push(chunk);
    });
    gunzip.on('end', () => resolve());
    gunzip.on('error', reject);
    source.on('error', reject);
    source.pipe(gunzip);
  });

  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Drop a leading UTF-8 byte-order mark, which `toString('utf-8')` keeps and `EJSON.parse` refuses
 * with `Unrecognized token`. The streaming reader does the same at its decode boundary. Built from
 * its code point, because a literal BOM in source is invisible.
 */
const BOM = String.fromCharCode(0xfeff);

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(BOM.length) : text;
}

/**
 * Read a JSON/NDJSON import file as text, refusing anything that will not fit in memory.
 *
 * `maxBytes` is a parameter only so the guard is testable without writing half a gigabyte to
 * disk — every caller in the app takes the default.
 */
export async function readJsonImportFile(
  filePath: string,
  maxBytes: number = MAX_JSON_IMPORT_BYTES
): Promise<string> {
  if (/\.gz$/i.test(filePath)) {
    return stripBom(await readGzipped(filePath, maxBytes));
  }

  const { size } = await stat(filePath);
  if (size > maxBytes) {
    throw tooLarge(size, maxBytes, false);
  }

  return stripBom(await readFile(filePath, 'utf-8'));
}
