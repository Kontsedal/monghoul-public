import { describe, expect, it } from 'bun:test';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  ClickhouseRowsError,
  ClickhouseRowTooLongError,
  MAX_EXCEPTION_BLOCK_BYTES,
  readRows
} from '@sidecar/providers/clickhouse/client/clickhouseRows';
import { rejection } from '@tests/helpers/rejection';

/**
 * The reader's two limits: a row's line limit does not depend on where its CRLF splits, and an
 * exception block that never ends is read as its head.
 */

const enc = new TextEncoder();

function stream(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? enc.encode(chunk) : chunk);
      }
      controller.close();
    }
  });
}

async function rows(chunks: Array<string | Uint8Array>, maxLineBytes: number): Promise<number> {
  let count = 0;
  for await (const item of readRows(stream(chunks), null, { maxLineBytes })) {
    if (item.kind === 'row') count++;
  }
  return count;
}

// Each head line is 5 bytes, under every limit below.
const HEAD = '["n"]\r\n["S"]\r\n';

describe('the line limit', () => {
  it('names the limit in the error, for a whole line and for a first chunk', async () => {
    for (const chunks of [
      [HEAD, '["xyz"]\n'],
      [HEAD, '["xyz"]']
    ]) {
      const error = await rejection<ClickhouseRowTooLongError>(rows(chunks, 6));
      expect(error).toBeInstanceOf(ClickhouseRowTooLongError);
      expect(error.name).toBe('ClickhouseRowTooLongError');
      expect(error.maxLineBytes).toBe(6);
      expect(error.message).toBe('The server sent a row over 6 bytes.');
    }
  });

  it('a row at the limit passes wherever its CRLF splits', async () => {
    // `["xy"]` is 6 bytes.
    for (const chunks of [
      [HEAD, '["xy"]\r\n'],
      [HEAD, '["xy"]', '\r\n'],
      [HEAD, '["xy"]\r', '\n'],
      [HEAD, '["x', 'y"]\r', '\n']
    ]) {
      expect(await rows(chunks, 6)).toBe(1);
    }
  });

  it('a row one byte over the limit fails wherever its line end splits', async () => {
    for (const chunks of [
      [HEAD, '["xyz"]\r\n'],
      [HEAD, '["xyz"]\r', '\n'],
      [HEAD, '["xyz"]', '\r\n']
    ]) {
      const error = await rejection<Error>(rows(chunks, 6));
      expect(error).toBeInstanceOf(ClickhouseRowsError);
    }
    // A CR inside the pending bytes that is not the last byte counts as a row byte.
    const inner = await rejection<Error>(rows([HEAD, '["a\rbc"'], 6));
    expect(inner).toBeInstanceOf(ClickhouseRowsError);
  });
});

describe('a skipped row over the line limit', () => {
  /** The rows after `skip`, as their first token's text. */
  async function rowsAfterSkip(chunks: string[], skip: number): Promise<string[]> {
    const out: string[] = [];
    for await (const item of readRows(stream(chunks), null, { maxLineBytes: 6, skip })) {
      if (item.kind === 'row') out.push((item.tokens[0] as { text: string }).text);
    }
    return out;
  }

  it('a window one row past a row over the limit skips that row and reads on', async () => {
    // `["far too long"]` passes the 6 bytes; the window one row on skips it, whole or in parts.
    for (const chunks of [
      [HEAD, '["far too long"]\r\n["ab"]\r\n'],
      [HEAD, '["far t', 'oo long"]\r', '\n["ab"]\r\n'],
      [HEAD, '["far too long"]', '\r\n["ab"]\r\n']
    ]) {
      expect(await rowsAfterSkip(chunks, 1)).toEqual(['ab']);
    }
  });

  it('a row over the limit that the window does not skip still stops the read', async () => {
    const error = await rejection<Error>(rowsAfterSkip([HEAD, '["a"]\n["far too long"]\n'], 1));
    expect(error).toBeInstanceOf(ClickhouseRowTooLongError);
  });
});

describe('the exception block limit', () => {
  it('a block that never ends is read as its head, with the server code', async () => {
    const tag = 'abcdefghijklmnop';
    const message = `Code: 395. DB::Exception: ${'x'.repeat(MAX_EXCEPTION_BLOCK_BYTES)}`;
    const chunk = enc.encode(`__exception__\r\n${tag}\r\n${message}`);
    const parts: Uint8Array[] = [];
    for (let at = 0; at < chunk.byteLength; at += 64 * 1024) {
      parts.push(chunk.subarray(at, at + 64 * 1024));
    }
    // More bytes after the limit: the reader stops before them.
    parts.push(enc.encode('y'.repeat(4 * MAX_EXCEPTION_BLOCK_BYTES)));
    let read = 0;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      }
    });
    const error = await rejection<ClickhouseServerError>(
      (async () => {
        for await (const _ of readRows(
          body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(part, controller) {
                read += part.byteLength;
                controller.enqueue(part);
              }
            })
          ),
          tag
        )) {
          // no row
        }
      })()
    );
    expect(error).toBeInstanceOf(ClickhouseServerError);
    expect(error.code).toBe(395);
    expect(error.message.length).toBeLessThanOrEqual(4001);
    expect(read).toBeLessThan(2 * MAX_EXCEPTION_BLOCK_BYTES);
  });
});
