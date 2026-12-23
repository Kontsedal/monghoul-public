import { describe, expect, it } from 'bun:test';
import { redisKeyPositions } from '@shared/providers/redis/redisCommandKeys';
import { lookupRedisCommand } from '@shared/providers/redis/redisCommandTable';
import { hasHiddenRedisParts } from '@shared/providers/redis/redisRedactionMarks';
import { tokenizeRedisLine } from '@shared/providers/redis/redisTokens';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  hideConfigSecrets,
  maskRedisCredentials,
  redactRedisText,
  redisCredentialLines,
  restoreRedisCredentials
} from '@sidecar/providers/redis/run/redisRedaction';

/**
 * A Redis command as a stored copy keeps it: every credential position hidden, a known name in
 * upper case, an unknown name as its size, keys quoted and cut, other arguments as their size; the
 * secret values of a `CONFIG GET` reply; and the key places of each key rule, found by walking the
 * options.
 */

const SECRET = 'hunter2';

describe('redactRedisText: credentials by position', () => {
  it('hides every password, wherever the command puts it', () => {
    const lines = [
      'AUTH hunter2',
      'auth user hunter2',
      'HELLO 3 AUTH default hunter2 SETNAME x',
      'MIGRATE h 6379 k 0 5000 AUTH hunter2',
      'MIGRATE h 6379 "" 0 5000 COPY AUTH2 u hunter2 KEYS a b',
      'ACL SETUSER bob on >hunter2 #hunter2 <hunter2 !hunter2',
      'CONFIG SET maxmemory 1 requirepass hunter2',
      'config set MASTERAUTH hunter2 masteruser hunter2 tls-key-file-pass hunter2',
      'CONFIG SET tls-client-key-file-pass hunter2 primaryauth hunter2 primaryuser hunter2'
    ];
    for (const line of lines) expect(redactRedisText(line), line).not.toContain(SECRET);
    // A value shows as its size anyway: the credential's place shows as hidden, so not even its
    // length is kept.
    expect(redactRedisText('auth user hunter2')).toBe('AUTH <hidden> <hidden>');
    expect(redactRedisText('ACL SETUSER bob on >hunter2 #hunter2 <hunter2 !hunter2')).toBe(
      'ACL SETUSER <3 bytes> <2 bytes> <hidden> <hidden> <hidden> <hidden>'
    );
    expect(
      redactRedisText('config set MASTERAUTH hunter2 masteruser hunter2 tls-key-file-pass hunter2')
    ).toBe('CONFIG SET <10 bytes> <hidden> <10 bytes> <hidden> <17 bytes> <hidden>');
    expect(
      redactRedisText(
        'CONFIG SET tls-client-key-file-pass hunter2 primaryauth hunter2 primaryuser hunter2'
      )
    ).toBe('CONFIG SET <24 bytes> <hidden> <11 bytes> <hidden> <11 bytes> <hidden>');
    expect(redactRedisText('MIGRATE h 6379 "" 0 5000 COPY AUTH2 u hunter2 KEYS a b')).toBe(
      'MIGRATE <1 byte> <4 bytes> <0 bytes> <1 byte> <4 bytes> <4 bytes> <5 bytes> <hidden> <hidden> <4 bytes> <1 byte> <1 byte>'
    );
    expect(redactRedisText('HELLO 3 AUTH default hunter2 SETNAME x')).toBe(
      'HELLO <1 byte> <4 bytes> <hidden> <hidden> <7 bytes> <1 byte>'
    );
    expect(redactRedisText('CONFIG SET maxmemory 1 requirepass hunter2')).toBe(
      'CONFIG SET <9 bytes> <1 byte> <11 bytes> <hidden>'
    );
  });

  it('a bare HELLO AUTH hides its user and password', () => {
    expect(redactRedisText('HELLO AUTH default hunter2')).toBe('HELLO <4 bytes> <hidden> <hidden>');
  });

  it('a key named AUTH is a key, not a credential', () => {
    expect(redactRedisText('GET AUTH')).toBe('GET AUTH');
  });
});

describe('redactRedisText: the stored form', () => {
  it('names a known command in upper case, and hides an unknown name and every value', () => {
    expect(redactRedisText('set user:1 hunter2')).toBe('SET user:1 <7 bytes>');
    expect(redactRedisText('config get maxmemory')).toBe('CONFIG GET <9 bytes>');
    // A password pasted alone reads as the command name.
    expect(redactRedisText('hunter2')).toBe('<7 bytes>');
    expect(redactRedisText('hunter2 more')).toBe('<7 bytes> <4 bytes>');
    // A known container with a subcommand the table does not hold shows the container only.
    expect(redactRedisText('XINFO hunter2 k')).toBe('XINFO <7 bytes> <1 byte>');
    expect(redactRedisText('CLIENT hunter2')).toBe('CLIENT <7 bytes>');
    // A lone container is a known name.
    expect(redactRedisText('config')).toBe('CONFIG');
  });

  it('quotes a binary key, cuts a long one at 256 bytes, and keeps one line a command', () => {
    expect(redactRedisText('GET "a\\x00b"')).toBe('GET "a\\x00b"');
    const long = 'k'.repeat(300);
    expect(redactRedisText(`GET ${long}`)).toBe(`GET ${'k'.repeat(256)}<+44 bytes>`);
    expect(redactRedisText('GET a\n\nDEL a b')).toBe('GET a\nDEL a b');
  });

  it('stores a text it cannot read as its byte count only', () => {
    expect(redactRedisText('SET k "hunter2')).toBe('<14 bytes>');
    expect(redactRedisText('GET a\nSET k "open')).toBe('<17 bytes>');
  });
});

describe('the key places of each key rule', () => {
  const keysOf = (line: string) => {
    const read = tokenizeRedisLine(line);
    if ('error' in read) throw new Error(read.error.message);
    const found = lookupRedisCommand(read.args);
    if (!('entry' in found)) throw new Error(`not a command: ${line}`);
    return redisKeyPositions(found.entry.name, found.entry.keys, read.args);
  };

  it('takes the server range, with a step and a last place from the end', () => {
    expect(keysOf('MSET a 1 b 2')).toEqual([1, 3]);
    expect(keysOf('BLPOP a b 5')).toEqual([1, 2]);
    expect(keysOf('OBJECT ENCODING k')).toEqual([2]);
    expect(keysOf('PING')).toEqual([]);
  });

  it('walks a key count, STREAMS, SORT and GEORADIUS as the server does', () => {
    expect(keysOf('ZUNIONSTORE d 2 a b WEIGHTS 1 2')).toEqual([1, 3, 4]);
    expect(keysOf('ZUNION 2 a b')).toEqual([2, 3]);
    expect(keysOf('ZUNION x a b')).toEqual([]);
    // A count past the arguments is cut to them, with no huge list.
    const started = performance.now();
    expect(keysOf('ZUNION 999999999 a')).toEqual([2]);
    expect(performance.now() - started).toBeLessThan(200);
    expect(redactRedisText('ZUNION 999999999 a')).toBe('ZUNION <9 bytes> a');
    // CLAIM takes its time on Redis 8.4 and newer.
    expect(keysOf('XREADGROUP GROUP g c CLAIM 100 BLOCK 0 STREAMS s >')).toEqual([9]);
    // A key may be named BLOCK or STREAMS: the walk reads the options, it does not search.
    expect(keysOf('XREAD COUNT 2 BLOCK 0 STREAMS s t 0 0')).toEqual([6, 7]);
    expect(keysOf('XREAD STREAMS block 0')).toEqual([2]);
    expect(keysOf('XREADGROUP GROUP g c NOACK STREAMS streams >')).toEqual([6]);
    expect(keysOf('XREAD STREAMS a b 0')).toEqual([]);
    expect(keysOf('SORT k BY w_* LIMIT 0 5 GET # ALPHA STORE d')).toEqual([1, 11]);
    expect(keysOf('SORT k BY store')).toEqual([1]);
    expect(keysOf('GEORADIUS g 1 2 5 km COUNT 3 STORE d STOREDIST e')).toEqual([1, 9, 11]);
    expect(keysOf('GEORADIUSBYMEMBER g m 5 km WITHDIST STORE d')).toEqual([1, 7]);
  });
});

describe('hideConfigSecrets', () => {
  const bulk = (text: string): RedisReply => ({
    kind: 'bulk',
    bytes: new TextEncoder().encode(text)
  });
  const texts = (reply: RedisReply) =>
    JSON.stringify(reply, (_key, value) =>
      value instanceof Uint8Array ? new TextDecoder().decode(value) : value
    );

  it('hides each secret pair of a RESP3 map and a RESP2 flat array, by its name', () => {
    const map = hideConfigSecrets({
      kind: 'map',
      entries: [
        [bulk('requirepass'), bulk(SECRET)],
        [bulk('MasterAuth'), bulk(SECRET)],
        [bulk('maxmemory'), bulk('0')]
      ]
    });
    expect(texts(map)).not.toContain(SECRET);
    expect(texts(map)).toContain('"maxmemory"},{"kind":"bulk","bytes":"0"');
    const flat = hideConfigSecrets({
      kind: 'array',
      items: [bulk('primaryauth'), bulk(SECRET), bulk('port'), bulk('6379')]
    });
    expect(texts(flat)).not.toContain(SECRET);
    expect(texts(flat)).toContain('hidden by Monghoul');
    expect(texts(flat)).toContain('6379');
  });

  it('passes an error and another shape as they are', () => {
    const error: RedisReply = { kind: 'error', bytes: new TextEncoder().encode('NOPERM x') };
    expect(hideConfigSecrets(error)).toBe(error);
    const one = bulk('requirepass');
    expect(hideConfigSecrets(one)).toBe(one);
  });
});

describe('redisCredentialLines', () => {
  it('finds each line that sends a credential, a line that does not parse too', () => {
    for (const text of [
      'AUTH u p',
      'HELLO 3 AUTH u p',
      'ACL SETUSER u >p',
      'MIGRATE h 1 k 0 5 AUTH p',
      'CONFIG SET requirepass p',
      'AUTH "p',
      'acl setuser "u >p'
    ]) {
      expect(redisCredentialLines(text), text).toEqual([0]);
    }
    expect(redisCredentialLines('GET a\nAUTH u p\nGET b')).toEqual([1]);
  });

  it('finds none in a read, a write, or a CONFIG SET of another setting', () => {
    for (const text of [
      'HGETALL "k"',
      'SET "k" v',
      'CONFIG SET maxmemory 100mb',
      'ACL SETUSER u on',
      'HELLO 3',
      'MULTI\nGET a\nEXEC',
      // A line that does not parse is flagged only when its first words name a credential command.
      'ACL LOG "open',
      'CONFIG GET "open'
    ]) {
      expect(redisCredentialLines(text), text).toEqual([]);
    }
  });
});

describe('hasHiddenRedisParts', () => {
  it("reads the stored form's marks, and nothing in a text with none", () => {
    expect(hasHiddenRedisParts(redactRedisText('SET k value'))).toBe(true);
    expect(hasHiddenRedisParts(redactRedisText('AUTH admin hunter2'))).toBe(true);
    expect(hasHiddenRedisParts(redactRedisText(`GET ${'k'.repeat(300)}`))).toBe(true);
    expect(hasHiddenRedisParts(redactRedisText('HGETALL user:1'))).toBe(false);
    expect(hasHiddenRedisParts('GET "a b"')).toBe(false);
  });
});

describe('maskRedisCredentials', () => {
  it('masks only the lines that send a credential, and keeps the line breaks', () => {
    const text = 'GET a\nAUTH admin hunter2\n\nHGETALL "user:1"\nCONFIG SET requirepass s3cret';
    expect(maskRedisCredentials(text)).toBe(
      'GET a\nAUTH <hidden> <hidden>\n\nHGETALL "user:1"\nCONFIG SET <11 bytes> <hidden>'
    );
    // A line that does not parse and starts like one is its byte count.
    expect(maskRedisCredentials('AUTH "hunter2\nGET a')).toBe('<13 bytes>\nGET a');
  });

  it('leaves a text with no credential as it is', () => {
    for (const text of ['GET a', 'SET k v\nTTL k', '', 'HELLO 3']) {
      expect(maskRedisCredentials(text)).toBe(text);
    }
  });
});

describe('restoreRedisCredentials', () => {
  it('puts each masked line back as the typed line, in order, and keeps an edit', () => {
    const current = 'AUTH admin hunter2\nGET a\nAUTH bob pw2\nHELLO 3 AUTH u p';
    const masked = maskRedisCredentials(current);
    expect(masked).toBe(
      'AUTH <hidden> <hidden>\nGET a\nAUTH <hidden> <hidden>\nHELLO <1 byte> <4 bytes> <hidden> <hidden>'
    );
    expect(restoreRedisCredentials(`${masked}\nTTL a`, current)).toBe(`${current}\nTTL a`);
    // A removed line stays removed, and the next masked line takes the next typed one.
    expect(
      restoreRedisCredentials('GET a\nAUTH <hidden> <hidden>\nAUTH <hidden> <hidden>', current)
    ).toBe('GET a\nAUTH admin hunter2\nAUTH bob pw2');
  });

  it('keeps a masked line with no typed line behind it, and a text with no credential', () => {
    expect(restoreRedisCredentials('AUTH <hidden> <hidden>', 'GET a')).toBe(
      'AUTH <hidden> <hidden>'
    );
    expect(restoreRedisCredentials('SET k v', 'GET a')).toBe('SET k v');
    // A line that does not parse is masked as its size, and comes back as typed.
    const broken = 'AUTH "hunter2';
    expect(restoreRedisCredentials(maskRedisCredentials(broken), broken)).toBe(broken);
  });
});

describe('redisCredentialLines finds a quoted name and SENTINEL', () => {
  it('reads a quoted word of a broken line as itself, and SENTINEL SET auth-pass', () => {
    expect(redisCredentialLines('"AUTH" default "s3cret')).toEqual([0]);
    expect(redisCredentialLines("GET a\n'acl' 'setuser' u \"p")).toEqual([1]);
    expect(redisCredentialLines('SENTINEL SET mymaster auth-pass s3cret')).toEqual([0]);
    expect(redisCredentialLines('sentinel set m sentinel-pass s3cret')).toEqual([0]);
    // A SENTINEL SET line that does not parse is one by its first words.
    expect(redisCredentialLines('SENTINEL SET m auth-pass "s3cret')).toEqual([0]);
    expect(redisCredentialLines('SENTINEL SET mymaster quorum 2')).toEqual([]);
    expect(redisCredentialLines('SENTINEL GET-MASTER-ADDR-BY-NAME auth-pass')).toEqual([]);
  });
});
