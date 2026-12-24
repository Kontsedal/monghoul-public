/**
 * The part file of an export. An export writes `<name>.<id>.part` and gives it the chosen name when
 * it is whole. So a failed or stopped export leaves no half file, and a file the user chose to
 * replace stays as it was until the new one is ready.
 */
import { copyFile, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { nanoid } from 'nanoid';
import { installChannel } from '../../platform/installKind';
import { logger } from '../../platform/logger';

/** A whole export that could not take its chosen name: the part file stays, and the error names it. */
export class PartKeptError extends Error {
  readonly part: string;

  constructor(part: string, cause: unknown) {
    super(
      `The export is whole, but it could not take its name. The file is ${part}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    );
    this.name = 'PartKeptError';
    this.part = part;
  }
}

/** The App Sandbox of the Mac App Store build opens the picked file, and no file beside it. */
const inAppSandbox = () => installChannel() === 'macappstore';

/** The name of the file an export writes before it is whole. */
export const partPathOf = (filePath: string, id: string) =>
  inAppSandbox() ? join(tmpdir(), `${basename(filePath)}.${id}.part`) : `${filePath}.${id}.part`;

/** Give a whole part file its chosen name. */
export async function movePart(part: string, filePath: string): Promise<void> {
  if (!inAppSandbox()) return rename(part, filePath);
  await copyFile(part, filePath);
  await removePartialFile(part);
}

/**
 * Remove a file an export left, and answer whether it is gone. The retries give a terminated
 * worker's teardown a moment to release the handle, because Windows refuses to unlink an open file.
 */
export async function removePartialFile(filePath: string, operationId?: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await unlink(filePath);
      logger.info({ operationId, filePath }, 'Removed a partial export file');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  logger.warn({ operationId, filePath }, 'Could not remove a partial export file');
  return false;
}

/** Run `write` on a part file, then give it the chosen name. A failure or a stop removes it. */
export async function writeThroughPart<T>(
  filePath: string,
  write: (part: string) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const part = partPathOf(filePath, nanoid());
  let result: T;
  try {
    result = await write(part);
    // A stop after the last byte still ends the export: the file never takes the name.
    signal?.throwIfAborted();
  } catch (error) {
    await removePartialFile(part);
    throw error;
  }
  try {
    await movePart(part, filePath);
  } catch (error) {
    throw new PartKeptError(part, error);
  }
  return result;
}
