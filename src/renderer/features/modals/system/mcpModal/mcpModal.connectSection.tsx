import type { MCPModalController as Controller } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdExpandMore, MdLink, MdRefresh, MdSettingsEthernet } from 'react-icons/md';
import { CopyButton, SettingRow } from './mcpModal.controls';
import { ConnectSnippets } from './mcpModal.setup';

/** What the Connecting row says of the server: never "Starting…" for one that could not start. */
function serverLine(server: Controller['server']): string {
  switch (server?.state) {
    case 'running':
      return `Port ${server.port}`;
    case 'failed':
      return 'Not running';
    case 'off':
      return 'Off';
    default:
      return 'Starting…';
  }
}

/**
 * Connecting an assistant: a summary row, and under it the port, the address, the snippets and the
 * token.
 */
export const ConnectSection = memo(function ConnectSection({
  ctrl,
  settings
}: {
  ctrl: Controller;
  settings: NonNullable<Controller['settings']>;
}) {
  return (
    <>
      {/* `SettingRow`: its description line carries the port and whether a token is set, the two
      facts the row exists to report, so it must not drop to the smallest size and weakest tier
      in the panel. */}
      <SettingRow
        label="Connecting an assistant"
        /* No "token set" clause: `MCPSettingsManager.init()` generates a token on first run and
        nothing ever clears it, so the clause would be a constant. The token has its own field
        one
        click away. */
        description={`${serverLine(ctrl.server)} · configuration snippets for Claude Code, Cursor, Codex and others.`}
        control={
          /*
          A CHEVRON, so the row reads as something that opens. A bare "Show details" button is a
          label and not an affordance: nothing says the panel below will unfold rather than a
          dialog
          opening. The chevron is the same glyph `Disclosure` uses for exactly this, rotated by
          state, and `aria-expanded` states it.
          */
          <Button
            variant="secondary"
            size="sm"
            onClick={ctrl.toggleConnectPanel}
            data-testid="mcp-connect-toggle"
            aria-expanded={ctrl.connectOpen}
          >
            {ctrl.connectOpen ? 'Hide' : 'Show details'}
            <MdExpandMore
              size={14}
              aria-hidden="true"
              className={`shrink-0 transition-transform duration-150 motion-reduce:transition-none ${
                ctrl.connectOpen ? '-rotate-180' : ''
              }`}
            />
          </Button>
        }
      />

      {ctrl.connectOpen && (
        <FormSection title="Port" icon={MdSettingsEthernet} variant="subtle">
          <div className="flex items-center gap-2">
            {/* `Input`, not a raw one: a hand-rolled field with `outline-none` gives a keyboard user no
            focus indication, and the primitive uses the control-border token. */}
            <Input
              id="mcp-port"
              inputSize="sm"
              type="number"
              value={ctrl.portValue}
              onChange={ctrl.handlePortChange}
              onBlur={ctrl.handlePortCommit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') ctrl.handlePortCommit();
              }}
              placeholder="Auto"
              min={1024}
              max={65535}
              /* The width goes on the WRAPPER. `Input` renders a `w-full` div around the field
                 (it has to hold the label and the error), so sizing the field alone leaves that
                 div still claiming the whole row — and the hint beside it gets shoved to the far
                 right of the section with a void in between. */
              wrapperClassName="w-24 shrink-0"
              className="font-mono"
            />
            <span className="text-xs text-foreground-tertiary">
              {settings.port
                ? 'Fixed port — your AI tool config stays stable across restarts'
                : 'Auto-assigned — port may change on restart'}
            </span>
          </div>
          {settings.port && settings.activePort && settings.port !== settings.activePort && (
            <div className="mt-2">
              {/* `AlertBox`, not a hand-rolled warning treatment. */}
              <AlertBox variant="warning">
                Port {settings.port} was unavailable — server is running on a different port. Try
                restarting the app or choose a different port.
              </AlertBox>
            </div>
          )}
        </FormSection>
      )}

      {/*
      Connection details: ONE section, not three cards. Three cards for three fields of one
      thing would read as three separate settings.
      */}
      {ctrl.connectOpen && (
        <FormSection title="Connection" icon={MdLink} variant="subtle">
          <div className="space-y-3">
            <FormField label="Server URL">
              <div className="flex items-center gap-1.5">
                <code
                  data-testid="mcp-server-url"
                  className="flex-1 text-xs font-mono px-2 py-1.5 rounded select-all overflow-x-auto bg-background text-foreground border border-border"
                >
                  {ctrl.serverUrl}
                </code>
                <CopyButton
                  onClick={() => ctrl.copyToClipboard(ctrl.serverUrl, 'url')}
                  copied={ctrl.copiedField === 'url'}
                />
              </div>
            </FormField>

            <ConnectSnippets ctrl={ctrl} />

            <FormField label="Auth token">
              <div className="flex items-center gap-1.5">
                {/* `overflow-x-auto`, like the Server URL row above: a 32-character token in a `flex-1`
                box does not shrink below its content, so at a 280px modal the row would run past
                its
                box with nothing to scroll (`bun run layout:check` reports it as `overflow`). */}
                <code
                  data-testid="mcp-token-display"
                  className="flex-1 min-w-0 text-xs font-mono px-2 py-1.5 rounded select-all overflow-x-auto bg-background text-foreground border border-border"
                >
                  {settings.token}
                </code>
                <CopyButton
                  onClick={() => ctrl.copyToClipboard(settings.token, 'token')}
                  copied={ctrl.copiedField === 'token'}
                />
                {/* `Button variant="ghost" size="xs"`, not a hand-rolled copy of it. */}
                <Button
                  variant="ghost"
                  size="xs"
                  data-testid="mcp-regenerate-btn"
                  onClick={ctrl.handleRegenerateToken}
                  title="Regenerate token"
                >
                  <MdRefresh size={12} />
                  Regenerate
                </Button>
              </div>
              <p className="text-xs mt-1.5 text-foreground-tertiary">
                Sent as <code className="font-mono">Authorization: Bearer …</code>, as every snippet
                here does. A setup with <code className="font-mono">?token=</code> in the URL still
                works, but a URL is kept in shell history and config files: move the token to the
                header.
              </p>
            </FormField>
          </div>
        </FormSection>
      )}
    </>
  );
});
