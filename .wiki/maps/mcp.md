# Map: MCP and AI access

The Model Context Protocol server inside the sidecar: how an AI client reaches it, what it may see,
what the user approves, and the tool catalog. Each line is one page and the question it answers.
Back to [the router](../index.md).

## The server

- [mcp](../modules/mcp.md): what is the MCP server, which page covers each part, and which rules do they share?
- [mcp-transport](../modules/mcp-transport.md): how does an AI client connect: the listener, sessions, the token, the stop?
- [mcp-tool-call](../flows/mcp-tool-call.md): what happens between an AI client's call and the tRPC procedure?
- [mcp-gate](../modules/mcp-gate.md): what does a tool call pass before its handler: switches, permissions, approval, audit?
- [mcp-scope](../modules/mcp-scope.md): what may an assistant see, and how does the scope guard hide the rest?
- [mcp-approval](../flows/mcp-approval.md): what happens when the user set a tool to Ask?

## The tool catalog

- [mcp-tools](../modules/mcp-tools.md): which tools exist, how are they grouped, and what does lazy exposure do?
- [mcp-v2-catalog](../flows/mcp-v2-catalog.md): what do `query_execute`, `result_get` and `operation_get` promise a client?
- [mcp-v2-migration](../guides/mcp-v2-migration.md): how does a client author move from the 1.x tool names to 2.0?

## Pitfalls

- [an-approved-mcp-query-runs-on-a-different-path](../pitfalls/an-approved-mcp-query-runs-on-a-different-path.md): why does a new parameter fail on Ask?
- [an-mcp-session-outlives-the-client-that-opened-it](../pitfalls/an-mcp-session-outlives-the-client-that-opened-it.md): why do session counts count launches?
- [mcp-lazy-tools-not-callable-in-claude-code](../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md): why is an enabled tool not callable?
