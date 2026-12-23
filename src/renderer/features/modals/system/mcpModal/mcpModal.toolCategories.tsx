import { READ_LABEL, RISK_LABEL, riskLabel } from '@renderer/features/aiActivity/mcpRiskLabels';
import type { MCPModalController as Controller } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { toolCategoryCopy } from '@renderer/features/modals/system/mcpModal/toolCategoryCopy';
import { Badge } from '@renderer/primitives/display/badge';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import type { SelectOption } from '@renderer/primitives/form/select';
import { Select } from '@renderer/primitives/form/select';
import { Switch } from '@renderer/primitives/form/switch';
import { FormSection } from '@renderer/primitives/layout/formSection';
import type { MCPPolicyDecision } from '@shared/mcp/mcpApprovals';
import type { MCPToolCategoryRow } from '@shared/mcp/mcpCategories';
import { memo } from 'react';
import { MdExpandLess, MdExpandMore, MdExtension } from 'react-icons/md';
import { SettingRow } from './mcpModal.controls';

/**
 * The value the per-tool dropdown carries for "no exception". Not `''`: `Select` renders its
 * placeholder for an empty value, and this option has a label of its own that says where the
 * answer comes from.
 */
const INHERIT = 'inherit';

/**
 * One tool's three choices — follow the row that governs it, always ask, always allow.
 *
 * The first option names its SOURCE and its current answer (`Default (ask)`), so the closed
 * dropdown on a tool with no exception still says what calling it does. The other two reuse the
 * tier dropdown's exact words, because they mean exactly the same thing one level down.
 */
function toolOverrideOptions(inherited: MCPPolicyDecision): SelectOption[] {
  return [
    { value: INHERIT, label: `Default (${inherited === 'ask' ? 'ask' : 'allow'})` },
    { value: 'ask', label: 'Ask first' },
    { value: 'allow', label: 'Allow' }
  ];
}

/**
 * The tool switchboard, the user's half of `enable_tools`: what an assistant may never be handed,
 * whatever it asks for. A row states the tool count and the worst risk class rather than 76 tool
 * names. The group names are plain words from `toolCategoryCopy.ts`, with a sentence on what
 * blocking costs; the raw id stays in the row's `title`.
 */
/**
 * What the collapsed Tools section says about itself. It counts single tools too, so switching one
 * off shows. Tools inside a blocked group are not counted twice.
 */
function summariseToolGroups(rows: readonly MCPToolCategoryRow[]): string {
  const groupsOff = rows.filter((row) => row.blocked).length;
  const toolsOff = rows
    .filter((row) => !row.blocked)
    .reduce((total, row) => total + row.tools.filter((tool) => tool.blocked).length, 0);

  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

  if (groupsOff === 0 && toolsOff === 0) return 'all available';
  if (toolsOff === 0) return `${plural(groupsOff, 'group')} switched off`;
  if (groupsOff === 0) return `${plural(toolsOff, 'tool')} switched off`;
  return `${plural(groupsOff, 'group')} and ${plural(toolsOff, 'tool')} switched off`;
}

/**
 * The tool list: one row per category, expandable to the individual tools, each with a
 * three-state permission dropdown that can follow its category or override it.
 *
 * The largest single block of the MCP modal and the only part with state of its own
 * (which rows are expanded), which is why it is a memo of its own rather than inline.
 */

export const ToolCategories = memo(function ToolCategories({
  ctrl,
  bare = false
}: {
  ctrl: Controller;
  /**
   * Render the rows WITHOUT the surrounding card — for the setup flow, where the step already
   * has a heading and a surface. A titled `FormSection` nested in a `SetupStep` gave the reader
   * a step title and then a redundant TOOLS micro-heading, in a card inside a card, which
   * `ui-guide.md` names on both counts.
   */
  bare?: boolean;
}) {
  const rows = ctrl.toolCategories;
  /**
   * The stored permissions, for the per-tool dropdowns two levels down. `undefined` only while the
   * settings read is in flight, and the dropdown is simply absent for that frame — a control
   * rendered against a policy nobody has read yet would show `Default (allow)` over a stored
   * `ask`, which is worse than not being there.
   */
  const policy = ctrl.settings?.toolPolicy;

  const shell = (children: React.ReactNode) =>
    bare ? (
      <div className="space-y-2">{children}</div>
    ) : (
      <FormSection title="Tools" icon={MdExtension}>
        {children}
      </FormSection>
    );

  if (ctrl.toolCategoriesFailed) {
    return shell(
      <AlertBox variant="error" data-testid="mcp-tools-error">
        Couldn’t read the tool groups. Nothing has changed about what assistants can reach — close
        this and open it again to retry.
      </AlertBox>
    );
  }

  // Still arriving. `null` is right for a frame and was ALSO what a failed read produced, which
  // is why the branch above exists: a section that is simply absent reads as a removed feature.
  if (rows.length === 0) return null;

  const summary = summariseToolGroups(rows);

  return shell(
    <>
      {/* The section summarises itself and opens on request. Sixteen groups would be the tallest
          thing in this panel by a distance, and switching one off is an EXCEPTION most people
          will never reach for — but the count belongs on screen either way, because "how much
          have I shut off" is the one thing you would open this to check. */}
      <div className="flex items-center gap-3">
        <p
          className="text-11 leading-snug flex-1 min-w-0 m-0 text-foreground-tertiary"
          data-testid="mcp-tools-summary"
        >
          {rows.length} groups · {summary}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={ctrl.toggleToolsPanel}
          data-testid="mcp-tools-toggle"
          aria-expanded={ctrl.toolsOpen}
          // There are two "Show details" buttons in this panel; unnamed they announce
          // identically.
          aria-label={ctrl.toolsOpen ? 'Hide tool groups' : 'Show tool groups'}
        >
          {ctrl.toolsOpen ? 'Hide' : 'Show details'}
        </Button>
      </div>

      {!ctrl.toolsOpen ? null : (
        <>
          <p
            className="text-11 leading-relaxed pb-1"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            Assistants load tools in groups as they need them. Switch a group off to keep it out of
            reach — it is refused even if the assistant asks for everything. Two cannot be switched
            off: <span className="font-medium">Queries and results</span> is the minimum an
            assistant needs to do anything, and <span className="font-medium">Tool loading</span> is
            how it asks for the others.
          </p>
          <ul className="list-none m-0 p-0 flex flex-col">
            {rows.map((row, index) => {
              const copy = toolCategoryCopy(row.category);
              const expanded = ctrl.expandedGroups.includes(row.category);
              const permanentCount = row.tools.filter((tool) => tool.risk === 'destructive').length;
              return (
                <li
                  key={row.category}
                  className="py-2"
                  style={{ borderTop: index > 0 ? '1px solid var(--color-border)' : 'none' }}
                  // The raw id, for a bug report. It is not on screen: it is the vocabulary this
                  // section exists to stop showing people.
                  title={row.category}
                >
                  <SettingRow
                    label={
                      /* The title IS the disclosure. A row collapsed to one line — name, count,
                     worst thing in it, on/off — is what makes sixteen of them scannable; the
                     sentence saying what switching it off would cost is a click away rather
                     than sixteen paragraphs stacked on open. */
                      <button
                        type="button"
                        onClick={() => ctrl.toggleGroupExpanded(row.category)}
                        aria-expanded={expanded}
                        data-testid={`mcp-category-expand-${row.category}`}
                        className="inline-flex items-center gap-1.5 text-left cursor-pointer bg-transparent p-0 text-sm font-medium text-foreground hover:text-action transition-colors"
                      >
                        {expanded ? <MdExpandLess size={14} /> : <MdExpandMore size={14} />}
                        {copy.title}
                        <span className="text-10 font-normal text-foreground-tertiary">
                          {/* "6 of 8 tools" only once some are individually off. A ratio on every
                              row would make sixteen unremarkable ones look like a state. */}
                          {row.tools.some((tool) => tool.blocked)
                            ? `${row.tools.filter((tool) => !tool.blocked).length} of ${row.toolCount} tools`
                            : row.toolCount === 1
                              ? '1 tool'
                              : `${row.toolCount} tools`}
                        </span>
                      </button>
                    }
                    description={expanded ? copy.description : ''}
                    control={
                      <div className="flex items-center gap-2">
                        {/* What is in the group, and the permanent case COUNTS rather than claims: a chip naming
                        the worst class the group holds would be untrue of the group
                        (`connections-admin` would
                        read "Permanent" when two of its three tools are not). `Read only` and
                        `Reversible` stay as
                        words because when they apply they are true of EVERY tool in the group.

                        In a FIXED-WIDTH right-aligned slot: three different chip widths inside a
                        `shrink-0` box
                        would zigzag down sixteen rows, and only the switch edge would line up. */}
                        <span className="w-[5.5rem] flex justify-end shrink-0">
                          {permanentCount > 0 ? (
                            <Badge variant="error">{permanentCount} permanent</Badge>
                          ) : row.tools.some((tool) => tool.risk !== 'read') ? (
                            <Badge variant="warning">{RISK_LABEL.write}</Badge>
                          ) : (
                            <Badge variant="neutral">{READ_LABEL}</Badge>
                          )}
                        </span>
                        {/* A Switch, not a Block button, and that is not a style preference. Fourteen `danger`
                        buttons down this list in the default state, when nothing is blocked on a
                        fresh install,
                        would read as a wall of red in a settings panel and get the direction
                        backwards: switching a
                        group OFF is the cautious act, and nothing in this section destroys
                        anything. It also
                        matches the rows above it, and one fixed-width control per row stops the
                        right-hand edge
                        jittering down sixteen lines. */}
                        <Switch
                          size="sm"
                          checked={!row.blocked}
                          disabled={!row.blockable}
                          onChange={() => ctrl.handleToggleCategoryBlocked(row.category)}
                          ariaLabel={
                            row.blockable
                              ? `${copy.title} — available to assistants`
                              : `${copy.title} — always available, cannot be switched off`
                          }
                          data-testid={`mcp-category-toggle-${row.category}`}
                        />
                      </div>
                    }
                  />
                  {expanded && (
                    /* The identifiers, two levels of disclosure in.
                       The plain name and the sentence are what the decision is MADE on. But "which
                       three tools"
                       is a fair question with one honest answer, and someone who has opened a group
                       has asked
                       it. Mono and verbatim — the way the audit trail
                       and the approval card's `title` render a tool name, because they are
                       identifiers and not prose. Most dangerous first, sorted server-side so two
                       reads cannot disagree. */
                    <ul
                      className="list-none mt-1.5 mb-0 pl-2 flex flex-col"
                      data-testid={`mcp-category-tools-${row.category}`}
                    >
                      {row.tools.map((tool) => {
                        /*
                         * What calling this tool does today, and what would change it.
                         *
                         * `tier` is `null` for a read — never gated, so there is nothing to
                         * override and the slot stays empty rather than offering a control that
                         * decides nothing. `Read only` in the column beside it already says why.
                         */
                        const override = tool.tier
                          ? (policy?.toolOverrides?.[tool.name] ?? null)
                          : null;
                        const inherited = tool.tier && policy ? policy[tool.tier] : null;
                        return (
                          <li
                            key={tool.name}
                            // `py-1` and a hover: each row is a control, and a row you can act on
                            // should say where
                            // the pointer is.
                            className="flex items-center gap-2 text-10 py-1 px-2 rounded transition-colors hover:bg-hover"
                          >
                            {/* The identifier, then what it does. The name is what an audit row and a bug report are
                            keyed on, so it leads; the sentence is what makes the switch beside it a
                            decision rather
                            than a guess.

                            Full-strength foreground, which is what the activity feed renders a tool
                            name at:
                            mono-versus-sans is not enough separation on its own at 10px.
                            `font-medium` on top because
                            the feed's name has a line to itself and this one is shoulder to shoulder with prose. */}
                            <span className="font-mono font-medium shrink-0 text-foreground">
                              {tool.name}
                            </span>
                            {/* Marked by the upgrade's switch rewrite: the notice above
                              names what it now includes and holds the decision. */}
                            {ctrl.reviewTools.some((marked) => marked.name === tool.name) && (
                              <span
                                className="shrink-0 text-warning"
                                data-testid={`mcp-tool-review-${tool.name}`}
                              >
                                needs your decision
                              </span>
                            )}
                            <span
                              className="truncate text-foreground-tertiary"
                              title={tool.summary}
                            >
                              {tool.summary}
                            </span>
                            <span className="flex-1" />
                            {/* Same fixed slot as the group's chip above, so a child switch column
                              lines up with the switch that governs it. */}
                            <span className="w-[5.5rem] flex justify-end shrink-0 text-foreground-tertiary">
                              {riskLabel(tool.risk)}
                            </span>
                            {/* Inert while the whole group is off: the group already forbids
                              everything in it. */}
                            {/* The per-tool exception: the durable answer to "stop asking me about
                              this one thing", where session trust ends with the connection and the
                              tier rows move forty tools at once. Inert with the switch, for the same
                              reason. Blocking a tool does not clear its stored exception. */}
                            <span className="w-[124px] flex justify-end shrink-0">
                              {inherited !== null && (
                                <Select
                                  options={toolOverrideOptions(inherited)}
                                  value={override ?? INHERIT}
                                  onChange={(value) =>
                                    ctrl.handleSetToolOverride(
                                      tool.name,
                                      value === INHERIT ? null : (value as MCPPolicyDecision)
                                    )
                                  }
                                  disabled={tool.blocked || row.blocked || !row.blockable}
                                  className="w-[124px]"
                                  selectSize="xs"
                                  aria-label={`${tool.name} — when to ask`}
                                  data-testid={`mcp-tool-policy-${tool.name}`}
                                />
                              )}
                            </span>
                            <Switch
                              size="sm"
                              checked={!tool.blocked && !row.blocked}
                              // A blocked tool of a group with no switch can be switched on, so a
                              // "Keep off" on the
                              // review notice is not final. It cannot be switched off again.
                              disabled={row.blocked || (!row.blockable && !tool.blocked)}
                              onChange={() => ctrl.handleToggleToolBlocked(tool.name)}
                              ariaLabel={`${tool.name} — available to assistants`}
                              data-testid={`mcp-tool-toggle-${tool.name}`}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
});

/**
 * One step of the setup flow. Numbered rather than sequenced: there is no state machine and no
 * "next". The steps are on screen together and can be answered in any order, because a user
 * who already knows which assistant they are wiring up should not have to walk a wizard to say
 * so. The numbers say what the flow expects of them, and the order is the safe one: both
 * BOUNDING steps (what it can reach, what it may never touch) before the wiring, and the thing
 * that starts the server last.
 *
 * **The number is a CSS counter, not a prop.** A counter follows DOM order and cannot disagree
 * with it, where a prop is left behind when the blocks are reordered.
 */
