import { buildSearchIndex } from '@renderer/results/values/searchUtils';
import type {
  SearchWorkerRequest,
  SearchWorkerResponse
} from '@renderer/workers/searchIndex.worker';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The search index worker, run in the test's window: the worker module sets `self.onmessage`, so
 * importing it here and calling that handler runs exactly the code a worker runs. Its texts must
 * equal the ones the window builds without a worker (`buildSearchIndex`), so a search finds the
 * same rows whichever built the index.
 */

const posted: SearchWorkerResponse[] = [];
const originalPost = self.postMessage;

beforeAll(async () => {
  (self as unknown as { postMessage: unknown }).postMessage = vi.fn(
    (message: SearchWorkerResponse) => posted.push(message)
  );
  await import('@renderer/workers/searchIndex.worker');
});
afterAll(() => {
  (self as unknown as { postMessage: unknown }).postMessage = originalPost;
});

/** The worker's answer to one request. */
function build(id: number, docs: unknown[]): SearchWorkerResponse {
  const handler = self.onmessage as ((event: MessageEvent<SearchWorkerRequest>) => void) | null;
  if (!handler) throw new Error('the worker set no onmessage');
  posted.length = 0;
  handler({ data: { id, docs } } as MessageEvent<SearchWorkerRequest>);
  const answer = posted.at(-1);
  if (!answer) throw new Error('the worker posted nothing');
  return answer;
}

/** Every value kind a result can hold, nested and in arrays. */
const DOCS: unknown[] = [
  {
    _id: { $oid: '64b7f0c2a1b2c3d4e5f60718' },
    Name: 'Alice',
    age: 30,
    active: true,
    gone: null,
    tags: ['Admin', { level: 2 }],
    address: { City: 'Paris', zip: '75001' }
  },
  {
    created: { $date: '2026-10-29T10:00:00.000Z' },
    updated: { $date: { $numberLong: '1761732000000' } },
    pattern: { $regex: '^ab', $options: 'i' },
    // The spelling a real result carries: the sidecar writes relaxed Extended JSON v2.
    regex: { $regularExpression: { pattern: '^Ab', options: 'i' } },
    loneRegex: { $regex: '^cd' },
    blob: { $binary: { base64: 'AAEC', subType: '00' } },
    stamp: { $timestamp: { t: 1700000000, i: 3 } },
    low: { $minKey: 1 },
    high: { $maxKey: 1 },
    code: { $code: 'function () {}' },
    link: { $ref: 'users', $id: 1 },
    loneRef: { $ref: 'users' },
    big: { $numberLong: '9007199254740993' },
    dec: { $numberDecimal: '1.50' },
    undef: { $undefined: true },
    empty: { $empty: null }
  },
  'a plain string',
  42,
  null,
  [{ nested: 'In An Array' }]
];

describe('the search index worker', () => {
  it('answers with the request id and one lowercased text per document', () => {
    const answer = build(7, DOCS);
    expect(answer.id).toBe(7);
    expect(answer.texts).toHaveLength(DOCS.length);
    for (const text of answer.texts) expect(text).toBe(text.toLowerCase());
    expect(answer.texts[0]).toContain('name\0alice');
    expect(answer.texts[0]).toContain('city\0paris');
    expect(answer.texts[0]).toContain('admin\0level\x002');
    // A null leaf and a null document add nothing.
    expect(answer.texts[0]).not.toContain('null');
    expect(answer.texts[4]).toBe('');
  });

  it('reads each Extended JSON value as the grid shows it', () => {
    const text = build(1, [DOCS[1]]).texts[0] ?? '';
    for (const part of [
      'created\x002026-10-29t10:00:00.000z',
      `updated\0${new Date(1761732000000).toISOString().toLowerCase()}`,
      'stamp\0timestamp(1700000000, 3)',
      'low\0minkey',
      'high\0maxkey',
      'code\0[code]',
      'blob\0[binary]',
      'loneregex\0/^cd/',
      'regex\0/^ab/i',
      'loneref\0[dbref]',
      'big\x009007199254740993'
    ]) {
      expect(text).toContain(part);
    }
  });

  it('builds the same texts as the window does without a worker', () => {
    expect(build(2, DOCS).texts).toEqual(buildSearchIndex(DOCS).texts);
  });

  it('answers an empty request with no texts', () => {
    expect(build(3, [])).toEqual({ id: 3, texts: [] });
  });
});
