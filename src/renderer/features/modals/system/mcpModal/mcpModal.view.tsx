import type { MCPModalController as Controller } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { Badge } from '@renderer/primitives/display/badge';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Switch } from '@renderer/primitives/form/switch';
import { FormSection } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { describeClients, describeClientsTitle } from '@shared/mcp/mcpSessions';
import { memo } from 'react';
import { MdStorage } from 'react-icons/md';
import { ActivitySection } from './mcpModal.activitySection';
import { ConnectSection } from './mcpModal.connectSection';
import { ScopePicker } from './mcpModal.controls';
import { PermissionsSection } from './mcpModal.permissionsSection';
import { ReviewNotice, UnreadableNotice } from './mcpModal.reviewNotice';
import { SetupStep } from './mcpModal.setup';
import { ToolCategories } from './mcpModal.toolCategories';

export const MCPModalView = memo(function MCPModalView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  if (ctrl.settingsFailed) {
    return (
      <Modal size="lg" title="AI Access" subtitle="Model Context Protocol">
        <div className="p-5" data-testid="mcp-modal">
          <AlertBox variant="error" data-testid="mcp-settings-error">
            Couldn’t read the AI access settings. Close this and open it again to retry.
          </AlertBox>
        </div>
      </Modal>
    );
  }

  if (ctrl.isLoading || !ctrl.settings) {
    return (
      <Modal size="lg" title="AI Access" subtitle="Model Context Protocol">
        <div data-testid="mcp-modal" className="p-5 text-xs text-foreground-secondary">
          Loading...
        </div>
      </Modal>
    );
  }

  const { settings } = ctrl;
  const showEnabledContent = settings.enabled;

  return (
    <Modal size="lg" title="AI Access" subtitle="Model Context Protocol">
      {/* `ModalContent` rather than a hand-rolled scroll box with an arbitrary `80vh` cap. */}
      <ModalContent data-testid="mcp-modal">
        {/*
        The pitch, and it renders in SETUP only. Someone with the server already running does
        not need "let an AI assistant drive Monghoul" above a switch whose own description says
        what it does.

        It makes no promise that everything the assistant does shows up in the app as you watch:
        reads change nothing on screen. The panel is scrupulous about absolutes everywhere else.
        */}
        {ctrl.setupMode && (
          <p className="text-xs leading-relaxed text-foreground-secondary">
            Let an AI assistant drive Monghoul — run queries, browse databases, manage connections,
            configure charts, and more. It connects over the Model Context Protocol; the queries and
            charts it makes appear in the app as you watch, and everything else it does is recorded
            in the AI activity trail.
          </p>
        )}

        {/*
        SETUP, not a switch. Choose what the assistant can reach, decide what it may never touch,
        and the last thing you press is the thing that turns it on, so nobody starts the server
        with an unrestricted scope and only then finds out there was a scope. Connecting an
        assistant is NOT a step in this list; see the note on the Start step for why it cannot be.
        */}
        {ctrl.setupMode && (
          <div className="space-y-4 [counter-reset:setup-step]" data-testid="mcp-setup">
            <SetupStep
              title="Choose what it can reach"
              description="Start from nothing and add what you want the assistant to see. An allowlist bounds which connections and databases its tools may target — a query that gets through still runs with the connection's own privileges, so for a hard boundary point the connection at a restricted database user."
            >
              <Switch
                data-testid="mcp-scope-toggle"
                checked={ctrl.scopeRestricted}
                onChange={ctrl.handleToggleScopeRestricted}
                label="Limit access"
                description="Off means every saved connection is reachable."
              />
              {ctrl.scopeRestricted && (
                <ScopePicker
                  rows={ctrl.scopeRows}
                  onToggleConnection={ctrl.handleToggleConnectionScope}
                  onToggleDatabase={ctrl.handleToggleDatabaseScope}
                  onToggleExpanded={ctrl.toggleScopeConnectionExpanded}
                />
              )}
            </SetupStep>

            <SetupStep
              title="Decide what it may never touch"
              description="Optional — assistants only load the groups they ask for, and each call still follows the permissions below. Switch a group off to put it out of reach entirely."
            >
              <ReviewNotice ctrl={ctrl} />
              <ToolCategories ctrl={ctrl} bare />
            </SetupStep>

            {/*
              No "connect your assistant" step in setup: the server binds its port only when it
              starts (port 0 on a first run), so the command would carry an empty URL beside a real
              token. The setup stops at Start, and the running view shows `ConnectSnippets` with
              the real URL and token.
            */}
            <SetupStep
              title="Start AI access"
              description="Nothing is saved until you press this — closing now leaves everything as it was. The address and token to paste into your assistant appear once access is running."
            >
              <div className="flex items-center gap-2">
                <Button
                  data-testid="mcp-start-access"
                  onClick={ctrl.handleStartAccess}
                  size="sm"
                  disabled={ctrl.starting}
                >
                  Start AI access
                </Button>
                {/* Not a blocker. An allowlist with nothing on it is a legitimate thing to start —
                    it is simply worth saying out loud, because "connected but reaches nothing"
                    otherwise looks like a broken assistant rather than a setting. */}
                {ctrl.scopeReachesNothing && (
                  <span
                    className="text-11"
                    data-testid="mcp-setup-reaches-nothing"
                    style={{ color: 'var(--color-warning)' }}
                  >
                    Nothing selected — the assistant will connect but reach no data.
                  </span>
                )}
              </div>
              {/* The setup stays open with every choice in place, so the user can try again. */}
              {ctrl.startError !== null && (
                <AlertBox
                  variant="error"
                  title="AI access did not start. Your choices are kept, so you can try again."
                  data-testid="mcp-start-error"
                >
                  {ctrl.startError}
                </AlertBox>
              )}
            </SetupStep>
          </div>
        )}

        {/* Enable Toggle — the running server's off switch. In setup the button above is the
            control, and a second one that does the same thing would be a second answer. */}
        {!ctrl.setupMode && (
          <div className="space-y-2">
            {/* Wraps: the status badge group beside the switch is `shrink-0`, and at 280px the
            two together would run past the modal. The badge takes its own line there. */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <Switch
                data-testid="mcp-enable-toggle"
                checked={settings.enabled}
                onChange={ctrl.handleToggleEnabled}
                label="AI access"
                description="Runs the local Model Context Protocol server assistants connect to. Each change below applies at once."
              />
              <div className="flex items-center gap-2 shrink-0">
                {/* The question this panel is most often opened to answer. */}
                {showEnabledContent && (
                  <span data-testid="mcp-session-status">
                    <Badge
                      variant={settings.activeClients.length > 0 ? 'success' : 'neutral'}
                      title={describeClientsTitle(settings.activeClients)}
                    >
                      {describeClients(settings.activeClients)}
                    </Badge>
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* The sidecar refuses every assistant while it cannot read the token, and the token box
            below would show an empty value with no reason. */}
        {showEnabledContent && settings.tokenUnreadable === true && (
          <AlertBox variant="error" data-testid="mcp-token-unreadable">
            The saved token cannot be read on this launch, so Monghoul refuses every assistant.
            Restart Monghoul with the system keychain available, or regenerate the token and update
            your assistants.
          </AlertBox>
        )}

        {/* The switch stays on, because it is the user's choice, but nothing says the server
            runs: the reason and a Retry, which starts it again with the stored settings. */}
        {showEnabledContent && ctrl.server?.state === 'failed' && (
          <AlertBox
            variant="error"
            title="AI access could not start."
            data-testid="mcp-server-failed"
          >
            <span data-testid="mcp-server-failed-reason">{ctrl.server.reason}</span> No assistant
            can connect until it starts. Free the port or choose another one under Connecting an
            assistant, then press Retry.
            <div className="mt-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={ctrl.handleRetryStart}
                disabled={ctrl.retrying}
                data-testid="mcp-server-retry"
              >
                {ctrl.retrying ? 'Retrying…' : 'Retry'}
              </Button>
            </div>
          </AlertBox>
        )}

        {/* A damaged saved setting acts at its strictest. The lists and rows below show that
            reading, and saving one of them again replaces the damaged value. */}
        {showEnabledContent && <UnreadableNotice unreadable={settings.unreadable ?? []} />}

        {/*
          Connecting comes first, collapsed (see the controller): it is touched once, when a client
          is wired up, and `handleStartAccess` opens it on that arrival. The sections below follow
          in descending blast radius: scope, permissions, verbs. The summary row shows the port and
          whether a token is set.
        */}
        {showEnabledContent && <ConnectSection ctrl={ctrl} settings={settings} />}

        {/*
        Access scope, and it comes FIRST deliberately.

        The sections answer "what can this assistant do" in descending blast radius: which data
        is reachable at all, then what may happen unattended, then which verbs exist. The setup
        flow asks the scope first too.

        It is a `FormSection` like its siblings so the panel's most consequential control has a
        title: the first Permissions row tells the reader that reads are "bounded by the access
        scope below", a name that must appear on screen.
        */}
        {showEnabledContent && (
          <FormSection title="Access scope" icon={MdStorage}>
            {/*
            Not "Choose which connections and databases MCP tools can see and use": that reads as a
            guarantee at both levels, and it is one only at the connection level. The database level
            bounds what the TOOLS TARGET: a query whose arguments pass the gate still runs against
            the
            connection's real driver client and can reach any database on that server. `FEATURES.md`
            is explicit about it; the switch is where a user would otherwise form the wrong belief.
            */}
            <Switch
              data-testid="mcp-scope-toggle"
              checked={ctrl.scopeRestricted}
              onChange={ctrl.handleToggleScopeRestricted}
              label="Limit access"
              description="Choose which connections MCP tools can use, and which databases they may target. A query that gets through still runs with the connection's own privileges — for a hard boundary, point the connection at a database user restricted to what you want reachable."
            />
            {ctrl.scopeRestricted && (
              <ScopePicker
                rows={ctrl.scopeRows}
                onToggleConnection={ctrl.handleToggleConnectionScope}
                onToggleDatabase={ctrl.handleToggleDatabaseScope}
                onToggleExpanded={ctrl.toggleScopeConnectionExpanded}
              />
            )}
          </FormSection>
        )}

        {showEnabledContent && <PermissionsSection ctrl={ctrl} settings={settings} />}

        {showEnabledContent && <ReviewNotice ctrl={ctrl} />}
        {showEnabledContent && <ToolCategories ctrl={ctrl} />}

        {showEnabledContent && <ActivitySection ctrl={ctrl} settings={settings} />}
      </ModalContent>
    </Modal>
  );
});
