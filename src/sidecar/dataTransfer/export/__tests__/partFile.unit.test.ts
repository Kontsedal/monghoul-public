import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  movePart,
  PartKeptError,
  partPathOf,
  removePartialFile,
  writeThroughPart
} from '@sidecar/dataTransfer/export/partFile';
import { rejection } from '@tests/helpers/rejection';

/**
 * The part file of an export: the chosen name gets a whole file or stays as it was, and a failed or
 * stopped export leaves nothing behind.
 */
let dir: string;
let channel: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-part-'));
  channel = process.env['MONGHOUL_INSTALL_CHANNEL'];
  delete process.env['MONGHOUL_INSTALL_CHANNEL'];
});

afterEach(() => {
  if (channel === undefined) delete process.env['MONGHOUL_INSTALL_CHANNEL'];
  else process.env['MONGHOUL_INSTALL_CHANNEL'] = channel;
  rmSync(dir, { recursive: true, force: true });
});

describe('writeThroughPart', () => {
  it('gives the chosen name the whole file, and answers what the writer answered', async () => {
    const target = join(dir, 'orders.csv');
    writeFileSync(target, 'old');
    const answer = await writeThroughPart(target, async (part) => {
      expect(part).not.toBe(target);
      await writeFile(part, 'new');
      expect(readFileSync(target, 'utf8')).toBe('old');
      return 3;
    });
    expect(answer).toBe(3);
    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['orders.csv']);
  });

  it('a failure removes the part, and keeps the file that was there', async () => {
    const target = join(dir, 'orders.csv');
    writeFileSync(target, 'old');
    const error = await rejection<Error>(
      writeThroughPart(target, async (part) => {
        await writeFile(part, 'half');
        throw new Error('disk full');
      })
    );
    expect(error.message).toBe('disk full');
    expect(readFileSync(target, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['orders.csv']);
  });

  it('a stop after the last byte still gives the name nothing', async () => {
    const controller = new AbortController();
    const target = join(dir, 'orders.csv');
    const error = await rejection<Error>(
      writeThroughPart(
        target,
        async (part) => {
          await writeFile(part, 'whole');
          controller.abort(new Error('Operation cancelled'));
        },
        controller.signal
      )
    );
    expect(error.message).toBe('Operation cancelled');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a whole file that cannot take its name stays, and the error says where', async () => {
    const target = join(dir, 'a-folder');
    mkdirSync(join(target, 'inside'), { recursive: true });
    const error = await rejection<PartKeptError>(
      writeThroughPart(target, (part) => writeFile(part, 'whole'))
    );
    expect(error).toBeInstanceOf(PartKeptError);
    expect(readFileSync(error.part, 'utf8')).toBe('whole');
  });
});

/** The App Sandbox lets the app write the picked file only, and nothing beside it. */
describe('in the Mac App Store build', () => {
  it('writes the part outside the picked folder, and copies it to the picked file', async () => {
    process.env['MONGHOUL_INSTALL_CHANNEL'] = 'macappstore';
    const target = join(dir, 'orders.csv');
    const part = partPathOf(target, 'op-1');
    expect(dirname(part)).not.toBe(dir);
    writeFileSync(part, 'whole');
    await movePart(part, target);
    expect(readFileSync(target, 'utf8')).toBe('whole');
    expect(existsSync(part)).toBe(false);
  });
});

describe('removePartialFile', () => {
  it('answers true for a file it removed and for one that was never made', async () => {
    const file = join(dir, 'x.part');
    writeFileSync(file, 'half');
    expect(await removePartialFile(file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(await removePartialFile(file)).toBe(true);
  });

  /** A folder at the path fails `unlink` on every system, as a handle not yet released does. */
  it('answers false for a file the system will not release', async () => {
    const file = join(dir, 'held.part');
    mkdirSync(file);
    expect(await removePartialFile(file)).toBe(false);
  }, 10_000);
});
