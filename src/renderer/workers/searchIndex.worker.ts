/**
 * Web Worker that builds search index text blobs off the main thread.
 *
 * Receives an array of documents, recursively extracts all keys and leaf values
 * into one lowercased string per document, then posts the string[] back.
 *
 * All helper functions are inlined to avoid importing renderer-side modules.
 */

function isExtendedJSONType(obj: unknown): obj is Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Object.keys(obj as Record<string, unknown>);
  return keys.length === 1 && (keys[0]?.startsWith('$') ?? false);
}

function isExpandable(value: unknown): boolean {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) return false;
  }
  return Array.isArray(value) || (typeof value === 'object' && value !== null);
}

function resolveDateValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && '$numberLong' in val) {
    const millis = Number((val as { $numberLong: string }).$numberLong);
    return new Date(millis).toISOString();
  }
  return String(val);
}

function getRawValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      const obj = value as Record<string, unknown>;
      const key = Object.keys(obj)[0]!;
      const val = obj[key];
      switch (key) {
        case '$date':
          return resolveDateValue(val);
        case '$regex':
          return `/${typeof val === 'string' ? val : String(val)}/`;
        // Extended JSON v2's spelling, the one a real result carries, as the grid reads it.
        case '$regularExpression': {
          const rx = val as { pattern?: string; options?: string };
          return `/${rx.pattern ?? ''}/${rx.options ?? ''}`;
        }
        case '$binary':
          return '[Binary]';
        case '$timestamp': {
          const ts = val as { t?: number; i?: number };
          return `Timestamp(${ts.t}, ${ts.i})`;
        }
        case '$minKey':
          return 'MinKey';
        case '$maxKey':
          return 'MaxKey';
        case '$code':
          return '[Code]';
        case '$ref':
          return '[DBRef]';
        default:
          return String(val ?? '');
      }
    }
  }
  if (Array.isArray(value) || typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

function collectSearchText(obj: unknown, parts: string[]): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj !== 'object') {
    parts.push(String(obj));
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) collectSearchText(obj[i], parts);
    return;
  }
  if (isExpandable(obj)) {
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      parts.push(key);
      collectSearchText(value, parts);
    }
    return;
  }
  parts.push(getRawValue(obj));
}

export interface SearchWorkerRequest {
  id: number;
  docs: unknown[];
}

export interface SearchWorkerResponse {
  id: number;
  texts: string[];
}

self.onmessage = (e: MessageEvent<SearchWorkerRequest>) => {
  const { id, docs } = e.data;
  const texts: string[] = new Array(docs.length);
  for (let i = 0; i < docs.length; i++) {
    const parts: string[] = [];
    collectSearchText(docs[i], parts);
    texts[i] = parts.join('\0').toLowerCase();
  }
  (self as unknown as Worker).postMessage({ id, texts } satisfies SearchWorkerResponse);
};
