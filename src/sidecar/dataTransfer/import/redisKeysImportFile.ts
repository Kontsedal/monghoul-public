/**
 * The reader of an Import keys file: the first line must be the export's header, the last line
 * its summary, and the lines between are read one at a time. A line over 64 MiB is skipped whole
 * without being held, and counted invalid. A line whose bytes are not UTF-8 is counted invalid
 * too, so a hand edit never writes other bytes.
 */
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { RedisExportEnd, RedisExportSummary } from '@shared/providers/redis/redisKeysExport';
import { RD_IMPORT_LINE_BYTES } from '@shared/providers/redis/redisKeysImport';
import { parseImportLine } from '../../providers/redis/transfer/redisKeysImportLines';

const NOT_KEYS_FILE_TEXT = 'This is not a Monghoul Redis keys file.';
const NEWER_FILE_TEXT = 'This file was made by a newer Monghoul.';
export const NOT_WHOLE_TEXT =
  'The file is not whole: it has no summary line. Export the keys again.';
const GZIP_TEXT = 'Monghoul reads .jsonl files. Unzip it first.';
export const NOT_UTF8_TEXT =
  'The first or the last line of the file is not UTF-8. Export the keys again.';

/** How much of the file's end the summary check reads. */
const TAIL_BYTES = 64 * 1024;

/** One line of the file, or a line the reader cannot give: over the bound, or not UTF-8. */
export type ImportFileLine =
  | { line: number; text: string; bytesRead: number }
  | { line: number; bad: 'tooLong' | 'utf8'; bytesRead: number };

/** A fatal decoder: a bad byte is a bad line, never U+FFFD. */
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** A line's bytes as text, or null when they are not UTF-8; the fatal decoder drops a BOM. */
function textOf(bytes: Uint8Array): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** The first line with a BOM and a trailing `\r` taken off. */
const clean = (text: string) => text.replace(/^﻿/, '').replace(/\r$/, '');

/**
 * Why the file cannot be imported, or its summary: a gzip file, a first line that is not the
 * header, a header of a newer version, or no summary line at the end. The header and
 * the summary are decoded as the run decodes a line, so neither can be a bad line the run then
 * counts as a key line.
 */
export async function checkImportFile(
  path: string
): Promise<{ refusal: string } | { size: number; summary: ExportCounts }> {
  const { size } = await stat(path);
  const file = await open(path, 'r');
  try {
    // A header with a 4 KiB pattern is longer than 4 KiB once JSON escapes it.
    const head = Buffer.alloc(Math.min(size, 64 * 1024));
    await file.read(head, 0, head.length, 0);
    if (head[0] === 0x1f && head[1] === 0x8b) return { refusal: GZIP_TEXT };
    const end = head.indexOf(0x0a);
    // A first line longer than the head is cut, so it is no header, whatever its bytes are.
    if (end === -1 && head.length < size) return { refusal: NOT_KEYS_FILE_TEXT };
    const firstText = textOf(head.subarray(0, end === -1 ? head.length : end));
    if (firstText === null) return { refusal: NOT_UTF8_TEXT };
    const header = parseImportLine(clean(firstText));
    if (header.kind !== 'header') return { refusal: NOT_KEYS_FILE_TEXT };
    const version = header.header['monghoulRedisKeys'];
    if (typeof version !== 'number') return { refusal: NOT_KEYS_FILE_TEXT };
    if (version > 1) return { refusal: NEWER_FILE_TEXT };
    const tailLength = Math.min(size, TAIL_BYTES);
    const tail = Buffer.alloc(tailLength);
    await file.read(tail, 0, tailLength, size - tailLength);
    const pieces: Buffer[] = [];
    for (let from = 0; from <= tail.length; ) {
      const at = tail.indexOf(0x0a, from);
      pieces.push(tail.subarray(from, at === -1 ? tail.length : at));
      if (at === -1) break;
      from = at + 1;
    }
    const lastAt = pieces.findLastIndex((piece) => piece.toString('latin1').trim() !== '');
    // A last line that starts before the tail is cut: it is no summary, and its cut is no fault.
    const cut = lastAt <= 0 && tailLength < size;
    const lastBytes = lastAt === -1 || cut ? null : (pieces[lastAt] ?? null);
    const lastText = lastBytes === null ? null : textOf(lastBytes);
    if (lastBytes !== null && lastText === null) return { refusal: NOT_UTF8_TEXT };
    const summary = lastText === null ? null : parseImportLine(clean(lastText));
    const counts = summary?.kind === 'summary' ? exportCountsOf(summary.summary) : null;
    if (counts === null) return { refusal: NOT_WHOLE_TEXT };
    return { size, summary: counts };
  } finally {
    await file.close();
  }
}

/** What the preview reads of a file's summary line. */
type ExportCounts = Pick<RedisExportSummary, 'keys' | 'ended'>;

const EXPORT_ENDS: readonly RedisExportEnd[] = ['complete', 'keyLimit', 'seenLimit', 'time'];
const isExportEnd = (value: unknown): value is RedisExportEnd =>
  EXPORT_ENDS.some((end) => end === value);

/** The key count and the end of a summary line; null when either is not what an export writes. */
function exportCountsOf(summary: Readonly<Record<string, unknown>>): ExportCounts | null {
  const keys = summary['keys'];
  const ended = summary['ended'];
  if (typeof keys !== 'number' || !Number.isSafeInteger(keys) || keys < 0) return null;
  return isExportEnd(ended) ? { keys, ended } : null;
}

/** The file's lines, the header and the summary too, one at a time; blank lines are left out. */
export async function* importFileLines(path: string): AsyncGenerator<ImportFileLine> {
  const stream = createReadStream(path);
  let parts: Buffer[] = [];
  let held = 0;
  let tooLong = false;
  let line = 0;
  let bytesRead = 0;
  const done = (bytes: Buffer): ImportFileLine | null => {
    line++;
    if (tooLong) return { line, bad: 'tooLong', bytesRead };
    let text: string;
    try {
      text = clean(utf8.decode(bytes));
    } catch {
      return { line, bad: 'utf8', bytesRead };
    }
    return text.trim() === '' ? null : { line, text, bytesRead };
  };
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0;
    for (;;) {
      const at = chunk.indexOf(0x0a, from);
      if (at === -1) break;
      bytesRead += at + 1 - from;
      const piece = chunk.subarray(from, at);
      // The line's end in this chunk counts too: a long line that ends here is over the bound.
      if (held + piece.length > RD_IMPORT_LINE_BYTES) tooLong = true;
      const out = done(tooLong ? Buffer.alloc(0) : Buffer.concat([...parts, piece]));
      parts = [];
      held = 0;
      tooLong = false;
      from = at + 1;
      if (out) yield out;
    }
    const rest = chunk.subarray(from);
    bytesRead += rest.length;
    if (!tooLong) {
      held += rest.length;
      // A line over the bound is skipped whole: none of it is held.
      if (held > RD_IMPORT_LINE_BYTES) {
        tooLong = true;
        parts = [];
      } else if (rest.length > 0) {
        parts.push(Buffer.from(rest));
      }
    }
  }
  if (tooLong || parts.length > 0) {
    const out = done(Buffer.concat(parts));
    if (out) yield out;
  }
}
