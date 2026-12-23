import { describe, expect, it } from 'bun:test';
import { clickhouseWriteWatcher, commitWatcher } from '../commitDropProxy';

/**
 * The COMMIT-drop proxy's message reader: it must find a simple-query COMMIT in any split of the
 * client's byte stream, and nothing else. Its ClickHouse reader finds each HTTP request whose URL
 * marks a write, across bodies of both kinds.
 */

function startup(): Buffer {
  const body = Buffer.from('user\0x\0database\0y\0\0');
  const message = Buffer.alloc(8 + body.length);
  message.writeInt32BE(message.length, 0);
  message.writeInt32BE(196608, 4);
  body.copy(message, 8);
  return message;
}

function sslRequest(): Buffer {
  const message = Buffer.alloc(8);
  message.writeInt32BE(8, 0);
  message.writeInt32BE(80877103, 4);
  return message;
}

function query(text: string): Buffer {
  const body = Buffer.from(`${text}\0`);
  const message = Buffer.alloc(5 + body.length);
  message.write('Q', 0);
  message.writeInt32BE(4 + body.length, 1);
  body.copy(message, 5);
  return message;
}

function parse(text: string): Buffer {
  const body = Buffer.from(`\0${text}\0\0\0`);
  const message = Buffer.alloc(5 + body.length);
  message.write('P', 0);
  message.writeInt32BE(4 + body.length, 1);
  body.copy(message, 5);
  return message;
}

/** Feeds `stream` in pieces of `size` bytes; answers how many COMMITs the watcher saw. */
function commitsIn(stream: Buffer, size: number): number {
  let seen = 0;
  const watch = commitWatcher(() => {
    seen++;
  });
  for (let at = 0; at < stream.length; at += size) watch(stream.subarray(at, at + size));
  return seen;
}

describe('commitWatcher', () => {
  const stream = Buffer.concat([
    sslRequest(),
    startup(),
    query('BEGIN'),
    query("INSERT INTO t VALUES ('COMMIT')"),
    query('  commit ; '),
    query('SELECT 1')
  ]);

  it('finds the one COMMIT in every split of the stream, one byte to all of it', () => {
    for (const size of [1, 2, 3, 5, 7, 13, stream.length]) {
      expect({ size, commits: commitsIn(stream, size) }).toEqual({ size, commits: 1 });
    }
  });

  it('does not see a COMMIT sent through the extended protocol, or a COMMIT word in data', () => {
    const extended = Buffer.concat([startup(), parse('COMMIT'), query('SELECT 1 AS commit')]);
    expect(commitsIn(extended, 4)).toBe(0);
  });
});

/** One HTTP/1.1 POST with a `Content-Length` body. */
function post(target: string, body: string): Buffer {
  const bytes = Buffer.from(body);
  return Buffer.concat([
    Buffer.from(`POST ${target} HTTP/1.1\r\nHost: x\r\nContent-Length: ${bytes.length}\r\n\r\n`),
    bytes
  ]);
}

/** One HTTP/1.1 POST with a chunked body. */
function chunkedPost(target: string, parts: string[]): Buffer {
  const chunks = parts.map((part) => `${Buffer.byteLength(part).toString(16)}\r\n${part}\r\n`);
  return Buffer.from(
    `POST ${target} HTTP/1.1\r\nHost: x\r\ntransfer-encoding: chunked\r\n\r\n${chunks.join('')}0\r\n\r\n`
  );
}

/** Feeds `stream` in pieces of `size` bytes; answers how many writes the watcher saw. */
function writesIn(stream: Buffer, size: number): number {
  let seen = 0;
  const watch = clickhouseWriteWatcher(() => {
    seen++;
  });
  for (let at = 0; at < stream.length; at += size) watch(stream.subarray(at, at + size));
  return seen;
}

describe('clickhouseWriteWatcher', () => {
  // A body that holds the mark is data, not a URL: only a request's target counts.
  const stream = Buffer.concat([
    post('/?readonly=2&database=demo', 'SELECT 1 /* ?wait_end_of_query=1 */'),
    chunkedPost('/?readonly=2', ['SELECT ', '\r\n0\r\n\r\n', 'wait_end_of_query=1']),
    post('/?database=demo&wait_end_of_query=1&max_execution_time=30', "INSERT INTO t VALUES ('a')"),
    post('/?query=INSERT+INTO+t+FORMAT+TSV&wait_end_of_query=1', '1\ta\n2\tb\n'),
    post('/?wait_end_of_query=10', 'SELECT 2'),
    post('/', '')
  ]);

  it('finds the two writes in every split of the stream, one byte to all of it', () => {
    for (const size of [1, 2, 3, 5, 7, 13, 64, stream.length]) {
      expect({ size, writes: writesIn(stream, size) }).toEqual({ size, writes: 2 });
    }
  });

  it('sees a write after a chunked read with a trailer on the same socket', () => {
    const trailer = Buffer.from(
      'POST /?readonly=2 HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nX-T: 1\r\n\r\n'
    );
    expect(
      writesIn(Buffer.concat([trailer, post('/?wait_end_of_query=1', 'DROP TABLE t')]), 4)
    ).toBe(1);
  });
});
