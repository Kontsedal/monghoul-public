import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

/**
 * The v2 MCP call shapes the integration suites share.
 *
 * `query_execute` takes a client-chosen operation ID that carries the runtime's generation, so a
 * suite asks `server_info` once per client. Each call gets a new ID unless the case passes one,
 * which is how a case sends a retry.
 */

const generations = new WeakMap<Client, string>();
let sequence = 0;

/** The runtime generation `server_info` publishes, cached per client. */
export async function generationOf(client: Client): Promise<string> {
  const known = generations.get(client);
  if (known !== undefined) return known;
  const raw = (await client.callTool({ name: 'server_info', arguments: {} })) as {
    content: Array<{ text?: string }>;
  };
  const generation = JSON.parse(raw.content[0]?.text ?? '{}').runtimeGeneration as string;
  generations.set(client, generation);
  return generation;
}

/** A new operation ID of the client's runtime. */
export async function newOperationId(client: Client): Promise<string> {
  sequence += 1;
  return `${await generationOf(client)}.test-${sequence}`;
}

export interface QueryCall {
  connectionId: string;
  dbName: string;
  code: string;
  title?: string;
  resultLimit?: number;
  mode?: 'tab' | 'headless';
  waitMs?: number;
  operationId?: string;
}

/** The arguments of a v2 `query_execute` call. */
export async function queryArgs(client: Client, call: QueryCall): Promise<Record<string, unknown>> {
  const presentation = {
    ...(call.mode === undefined ? {} : { mode: call.mode }),
    ...(call.title === undefined ? {} : { title: call.title })
  };
  return {
    operationId: call.operationId ?? (await newOperationId(client)),
    connectionId: call.connectionId,
    request: {
      version: 1,
      providerId: 'mongodb',
      kind: 'javascript',
      database: call.dbName,
      text: call.code
    },
    ...(call.resultLimit === undefined ? {} : { limits: { resultLimit: call.resultLimit } }),
    ...(Object.keys(presentation).length === 0 ? {} : { presentation }),
    ...(call.waitMs === undefined ? {} : { waitMs: call.waitMs })
  };
}

/**
 * A string's placeholder in a sweep over every tool: `"0"` where the schema's pattern refuses the
 * word and takes `"0"`, as a Redis `dbName` does, so the call reaches the tool and not the
 * protocol's check.
 */
export function placeholderFor(pattern: string | undefined, word: string): string {
  if (pattern === undefined || new RegExp(pattern, 'u').test(word)) return word;
  return new RegExp(pattern, 'u').test('0') ? '0' : word;
}

/** A tool answer: the first text, parsed when it is JSON, and the error flag. */
export interface ToolAnswer {
  text: string;
  isError: boolean;
  json: any;
}

export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolAnswer> {
  const raw = (await client.callTool({ name, arguments: args })) as {
    content: Array<{ text?: string }>;
    isError?: boolean;
  };
  const text = raw.content[0]?.text ?? '';
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { text, isError: raw.isError === true, json };
}

/** Run a query with `query_execute` and answer its parsed v2 answer. */
export async function executeQuery(client: Client, call: QueryCall): Promise<ToolAnswer> {
  return callTool(client, 'query_execute', await queryArgs(client, call));
}

/** The native payload of a `completed` answer or a `result_get` envelope. */
export function payloadOf(answer: any): any {
  return answer?.state === 'completed' ? answer.result?.result : answer?.result;
}
