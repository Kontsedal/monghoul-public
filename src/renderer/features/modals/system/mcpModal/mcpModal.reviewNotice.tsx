import type { MCPModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { memo } from 'react';
import { MdOpenInNew } from 'react-icons/md';

/**
 * The one notice of the 2.0 tool rename.
 *
 * The upgrade carried every switch over to the new tool names. Where one new tool does the work of
 * several 1.x tools whose switches disagreed, it stayed off and was marked, and the decision is
 * the user's. The notice lists those tools with what each now includes, and decides each in one
 * click, so a marked tool of a group with no switch (Queries and results) and a tool in a closed
 * Tools section can be decided too. It shows while a tool is marked, and goes with the last mark.
 */
export const ReviewNotice = memo(function ReviewNotice({ ctrl }: { ctrl: MCPModalController }) {
  const tools = ctrl.reviewTools;
  if (tools.length === 0) return null;
  const count = tools.length === 1 ? 'One tool needs' : `${tools.length} tools need`;
  // A rename of one 1.x tool is marked too: "several" is said only when it is true.
  const merged = tools.some((tool) => tool.includes.length > 1);
  return (
    <AlertBox variant="warning" title="The AI tools have new names" data-testid="mcp-review-notice">
      <p>
        Your switches carried over. {count} your decision:{' '}
        {merged
          ? 'each now does the work of older tools that were not all switched on, so it stays off until you choose.'
          : 'it was off under its older name, so it stays off until you choose.'}
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {tools.map((tool) => (
          <li
            key={tool.name}
            className="flex flex-col gap-1"
            data-testid={`mcp-review-tool-${tool.name}`}
          >
            <span className="font-mono font-medium text-foreground">{tool.name}</span>
            {tool.summary !== '' && (
              <span className="text-foreground-secondary">{tool.summary}</span>
            )}
            <span className="text-foreground-secondary">
              Now includes{' '}
              <span className="font-mono" data-testid={`mcp-review-includes-${tool.name}`}>
                {tool.includes.join(', ')}
              </span>
              .
            </span>
            {tool.groupOff && (
              <span className="text-foreground-secondary">
                Its group is switched off, so the tool stays out of reach until the group is on.
              </span>
            )}
            <span className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => ctrl.handleTurnOnReviewedTool(tool.name)}
                aria-label={`Turn on ${tool.name}`}
                data-testid={`mcp-review-turn-on-${tool.name}`}
              >
                Turn on
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => ctrl.handleKeepOffReviewedTool(tool.name)}
                aria-label={`Keep ${tool.name} off`}
                data-testid={`mcp-review-keep-off-${tool.name}`}
              >
                Keep off
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <Button
        variant="ghost"
        size="xs"
        className="mt-2"
        onClick={ctrl.openMigrationGuide}
        data-testid="mcp-review-guide"
      >
        <MdOpenInNew size={11} />
        Read the 2.0 tool guide
      </Button>
    </AlertBox>
  );
});

/**
 * Saved AI Access settings that cannot be read. The sidecar reads a damaged block list as
 * everything off and a damaged policy as every row on Ask, so this says why the panel looks like
 * that and how to clear it: save that setting again.
 */
export const UnreadableNotice = memo(function UnreadableNotice({
  unreadable
}: {
  unreadable: readonly string[];
}) {
  const switches = unreadable.includes('blockedTools') || unreadable.includes('blockedCategories');
  const policy = unreadable.includes('toolPolicy');
  if (!switches && !policy) return null;
  return (
    <AlertBox
      variant="error"
      title="Some saved AI Access settings cannot be read"
      data-testid="mcp-settings-unreadable"
    >
      <ul className="flex flex-col gap-1">
        {switches && (
          <li data-testid="mcp-settings-unreadable-switches">
            The tool switches are damaged, so every tool you can switch off is off. Turn on the
            groups and tools you want under Tools to save the switches again.
          </li>
        )}
        {policy && (
          <li data-testid="mcp-settings-unreadable-policy">
            The permissions are damaged, so every change an assistant asks for waits for your
            approval. Set each row under Permissions to save them again.
          </li>
        )}
      </ul>
    </AlertBox>
  );
});
