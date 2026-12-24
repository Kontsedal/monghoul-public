import type { MCPModalController as Controller } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { Button } from '@renderer/primitives/form/button';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { describeClients, describeClientsTitle } from '@shared/mcp/mcpSessions';
import { memo } from 'react';
import { MdOpenInNew } from 'react-icons/md';
import { CopyButton } from './mcpModal.controls';

/**
 * The connect half of the modal: the numbered setup steps and the per-client config
 * snippets, with their copy buttons.
 */

export const SetupStep = memo(function SetupStep({
  title,
  description,
  children
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex gap-2.5 [counter-increment:setup-step]">
      <span
        aria-hidden="true"
        data-testid="mcp-setup-step-number"
        className="shrink-0 w-5 h-5 rounded-full text-10 font-semibold flex items-center justify-center mt-0.5 bg-background-tertiary text-foreground-secondary before:content-[counter(setup-step)]"
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        {/*
        WEIGHT AND FULL FOREGROUND, because this heading sits above PROSE.

        A `FormSection` heading sits above field labels, which are a colour tier lower, so the
        heading outranks its contents by colour. Here the body below it is `text-xs` on
        `--color-foreground-secondary`: the SAME size and the SAME tier, so mono and caps would not
        rank the heading above it. Caps at 10px also lose the ascender cues small lowercase relies
        on, so without weight they "read as faded debris". Weight is the instrument, not size:
        `guides/ui-guide.md` principle 2 puts weight and position ahead of colour.
        */}
        <h3 className="text-10 font-mono font-semibold uppercase text-foreground">{title}</h3>
        {description && (
          <p className="text-xs leading-relaxed text-foreground-secondary">{description}</p>
        )}
        {children}
      </div>
    </section>
  );
});

/**
 * Pick an assistant, copy its configuration. One component because it is one action: the tab you
 * choose decides the snippet you copy, and two steps would make a user click a tab, scroll past
 * a scope picker, and copy something they had to scroll back to
 * check. Rendered by BOTH the setup flow and the running-server settings.
 */
export const ConnectSnippets = memo(function ConnectSnippets({ ctrl }: { ctrl: Controller }) {
  const clients = ctrl.settings?.activeClients ?? [];
  return (
    <div>
      <span
        className="text-10 font-mono uppercase mb-1.5 block"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Connect from
      </span>
      {/*
      `SegmentedGroup` in its `wrapped` layout, not a `tablist` and not a row of `aria-pressed`
      buttons: `role="tab"` needs a panel id and arrow keys, and a row of buttons is six tab
      stops. The primitive's radios give both: Tab reaches the group once, the arrow keys move in
      it, and a screen reader hears a radio group named "Connect from" without that label
      repeated on screen.

      `wrapped`, because six client names do not fit a narrow modal: the boxes flow onto more
      lines instead of running past the edge. The test ids are on the radios, as
      `mcp-snippet-tab-<id>`; a person chooses one by clicking its label.
      */}
      <SegmentedGroup
        layout="wrapped"
        ariaLabel="Connect from"
        testIdPrefix="mcp-snippet-tab"
        className="mb-2"
        options={ctrl.snippets.map((s) => ({ key: s.id, label: s.label }))}
        value={ctrl.activeSnippet}
        onChange={ctrl.setActiveSnippet}
      />
      {ctrl.snippets.map(
        (s) =>
          s.id === ctrl.activeSnippet && (
            <div key={s.id}>
              <div className="flex items-start gap-1.5">
                {/*
                  `bg-background` is darker than both surfaces this block sits on (a
                  `background-secondary` section, or the modal's `background-tertiary`), so it reads
                  as a code block either way; the border is the second signal.
                */}
                <code
                  data-testid="mcp-snippet-code"
                  className="flex-1 text-xs font-mono px-2 py-1.5 rounded select-all overflow-x-auto whitespace-pre bg-background text-foreground border border-border max-h-[120px] overflow-y-auto"
                >
                  {s.command}
                </code>
                <CopyButton
                  onClick={() => ctrl.copyToClipboard(s.command, `snippet-${s.id}`)}
                  copied={ctrl.copiedField === `snippet-${s.id}`}
                />
              </div>
              {s.note && (
                <p
                  data-testid="mcp-snippet-note"
                  className="text-xs mt-1.5"
                  style={{ color: 'var(--color-warning)' }}
                >
                  {s.note}
                </p>
              )}
            </div>
          )
      )}
      {ctrl.activeSnippet !== 'claude-code' && ctrl.activeSnippet !== 'codex' && (
        <p className="text-xs mt-1.5" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {ctrl.activeSnippet === 'claude-desktop'
            ? 'Add to claude_desktop_config.json'
            : ctrl.activeSnippet === 'cursor'
              ? 'Add to .cursor/mcp.json'
              : ctrl.activeSnippet === 'windsurf'
                ? 'Add to ~/.codeium/windsurf/mcp_config.json'
                : ctrl.activeSnippet === 'gemini'
                  ? 'Add to ~/.gemini/settings.json'
                  : ''}
        </p>
      )}
      {/* A client set up for 1.x calls the 1.x tool names, which 2.0 does not answer. */}
      <p
        className="text-11 mt-2 flex flex-wrap items-center gap-1.5"
        style={{ color: 'var(--color-foreground-tertiary)' }}
        data-testid="mcp-migration-guide"
      >
        Monghoul 2.0 renamed the AI tools. A client set up for 1.x needs the new names.
        <Button variant="ghost" size="xs" onClick={ctrl.openMigrationGuide}>
          <MdOpenInNew size={11} />
          Read the 2.0 tool guide
        </Button>
      </p>
      {/*
        The last question the setup flow leaves open: did any of this work?

        The client list is the sidecar's live registry, filled on the MCP `initialize`
        handshake, so this flips by itself the moment the assistant actually connects — no test
        call to run and no button to press, and it NAMES what connected, which is the answer to
        "did this work" rather than a number that could be anything. Only while the server is
        RUNNING: before that the honest answer is "not yet", and a line promising a connection
        that cannot happen yet is worse than no line.
      */}
      {ctrl.settings?.enabled === true && (
        <p
          className="text-11 mt-2 flex items-center gap-1.5"
          data-testid="mcp-handshake-status"
          style={{
            color: clients.length > 0 ? 'var(--color-success)' : 'var(--color-foreground-tertiary)'
          }}
          title={clients.length > 0 ? describeClientsTitle(clients) : undefined}
        >
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              backgroundColor:
                clients.length > 0 ? 'var(--color-success)' : 'var(--color-foreground-tertiary)'
            }}
          />
          {clients.length === 0
            ? 'Waiting for your assistant to connect…'
            : describeClients(clients)}
        </p>
      )}
    </div>
  );
});
