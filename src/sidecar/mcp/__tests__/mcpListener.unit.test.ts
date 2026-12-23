import { describe, expect, it } from 'bun:test';
import { MCP_MAX_REQUEST_BODY_BYTES, mcpServeOptions } from '@sidecar/mcp/transport/transport';

/**
 * The MCP listener's body cap: a real `Bun.serve` built from `mcpServeOptions`, the options
 * both listeners in `app.ts` take. A body whose Content-Length passes the cap is refused before
 * the handler runs; a chunked body reaches the handler, and its read stops at the cap, so the
 * transport's sniff never holds more than 8 MiB. A body between the SDK's 4 MiB bound and the
 * cap still reaches the handler, where the SDK answers its JSON 413.
 */

async function post(bytes: number): Promise<{ status: number; handled: number }> {
  let handled = 0;
  const server = Bun.serve(
    mcpServeOptions('127.0.0.1', 0, () => {
      handled += 1;
      return new Response('handled');
    })
  );
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(bytes)
    }).catch(() => null);
    // Bun answers 413 and closes the connection while a large body is still being sent, so the
    // client sometimes sees the reset instead of the answer. Either way the handler never ran.
    if (response === null) return { status: 0, handled };
    await response.arrayBuffer();
    return { status: response.status, handled };
  } finally {
    server.stop(true);
  }
}

describe('the MCP listener', () => {
  it('caps a body at twice the SDK bound', () => {
    expect(MCP_MAX_REQUEST_BODY_BYTES).toBe(8 * 1024 * 1024);
    expect(mcpServeOptions('127.0.0.1', 0, () => new Response()).maxRequestBodySize).toBe(
      MCP_MAX_REQUEST_BODY_BYTES
    );
  });

  it('refuses a body over the cap before the handler runs', async () => {
    const { status, handled } = await post(MCP_MAX_REQUEST_BODY_BYTES + 1024);
    expect(handled).toBe(0);
    expect([413, 0]).toContain(status);
  });

  it('hands a body over the SDK bound but under the cap to the handler', async () => {
    expect(await post(5 * 1024 * 1024)).toEqual({ status: 200, handled: 1 });
  });

  it('keeps the idle timeout above the stream keepalive', () => {
    expect(mcpServeOptions('127.0.0.1', 0, () => new Response()).idleTimeout).toBe(255);
  });
});
