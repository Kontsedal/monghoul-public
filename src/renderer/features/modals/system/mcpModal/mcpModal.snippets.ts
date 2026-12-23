import type { MCPSnippet } from './mcpModal.types';

/**
 * Every client Monghoul documents, in the order the tabs show them.
 *
 * The token goes in an `Authorization` header for every client: each one can set it, Codex
 * through `http_headers` in its `config.toml`. A `?token=` query parameter would put a bearer
 * secret everywhere a URL is kept: shell history, a config file in version control, a proxy log.
 * The sidecar still accepts the query form (`extractToken` in `sidecar/platform/httpServer.ts`), so
 * a setup an earlier version gave keeps working.
 */
export function buildSnippets(url: string, token: string): MCPSnippet[] {
  const json = (config: Record<string, unknown>) => JSON.stringify(config, null, 2);
  const headers = { Authorization: `Bearer ${token}` };
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      command: `claude mcp add monghoul --transport http "${url}" --header "Authorization: Bearer ${token}"`
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      command: json({ mcpServers: { monghoul: { transport: 'http', url, headers } } })
    },
    {
      id: 'cursor',
      label: 'Cursor',
      command: json({ mcpServers: { monghoul: { url, headers } } })
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      command: json({ mcpServers: { monghoul: { serverUrl: url, headers } } })
    },
    {
      id: 'codex',
      label: 'Codex',
      command: [
        '[mcp_servers.monghoul]',
        `url = "${url}"`,
        `http_headers = { Authorization = "Bearer ${token}" }`
      ].join('\n'),
      // `codex mcp add` has no flag for a header; the config file has.
      note: 'Add this to ~/.codex/config.toml.'
    },
    {
      id: 'gemini',
      label: 'Gemini CLI',
      command: json({ mcpServers: { monghoul: { httpUrl: url, headers } } })
    }
  ];
}
