import type { MCPModalController as Controller } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import {
  permissionTierCopy,
  READ_TIER_COPY
} from '@renderer/features/modals/system/mcpModal/permissionTierCopy';
import { Badge } from '@renderer/primitives/display/badge';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import { Switch } from '@renderer/primitives/form/switch';
import { FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdShield } from 'react-icons/md';
import { SettingRow } from './mcpModal.controls';

/** The standing answer for a risk class. Ask first is listed first: it is the safer reading. */
const POLICY_OPTIONS: SelectOption[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'allow', label: 'Allow' }
];

/** Permissions: what an AI client may do without asking a human first. */
export const PermissionsSection = memo(function PermissionsSection({
  ctrl,
  settings
}: {
  ctrl: Controller;
  settings: NonNullable<Controller['settings']>;
}) {
  return (
    <FormSection title="Permissions" icon={MdShield}>
      <SettingRow
        label={READ_TIER_COPY.label}
        description={READ_TIER_COPY.description}
        control={<Badge variant="neutral">Always allowed</Badge>}
      />
      {/* Without this, a failed tier read leaves this section showing its always-allowed
          row and NO dropdowns — a permissions panel that appears to have no permissions.
          The rows below render off `permissionTiers`, which is empty in both cases. */}
      {ctrl.permissionTiersFailed && (
        <AlertBox variant="error" data-testid="mcp-permissions-error">
          Couldn’t read the permission rows. Your stored permissions are unchanged and are still
          being enforced — close this and open it again to retry.
        </AlertBox>
      )}
      {/* One row per TIER, in ascending stakes, and the split is the point. Keyed on the
          risk class alone this section was unsettable: `theme_delete` and a query holding
          `drop` are both destructive, so silencing the prompt for a colour scheme also
          silenced the one before a clone. `permissionTierCopy.ts` names the rows;
          `toolTouches.ts` decides which one a tool is in. */}
      {ctrl.permissionTiers.map((row) => {
        const copy = permissionTierCopy(row.tier);
        return (
          <SettingRow
            key={row.tier}
            label={copy.label}
            description={copy.description}
            control={
              <div className="flex items-center gap-2">
                <span
                  className="text-10 shrink-0 tabular-nums"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  {row.toolCount === 1 ? '1 tool' : `${row.toolCount} tools`}
                </span>
                <Select
                  data-testid={`mcp-policy-${row.tier}`}
                  options={POLICY_OPTIONS}
                  value={settings.toolPolicy[row.tier]}
                  onChange={(value) => ctrl.handleSetPolicy(row.tier, value as 'allow' | 'ask')}
                  /* Full width once `SettingRow` stacks; 120px beside its label above. */
                  className="w-full sm:w-[120px]"
                  selectSize="sm"
                />
              </div>
            }
          />
        );
      })}
      {/*
        Not a permission — a permission's SIDE EFFECT, which is why it sits under the rows
        rather than among them. Every row above decides whether a call is asked about; this
        decides what an unasked query leaves behind, and the sidecar reads it only after the
        gate has already let the call through (`mcp/tools/query/queryTools.ts`).

        The description has to carry both exceptions, because the setting reads like a
        blanket "no more tabs" and is not one: an approval IS a tab, and a protected target
        always raises one.
      */}
      <SettingRow
        label="Run queries without a tab"
        description="Results go straight back to the assistant and no tab opens. Anything that needs your approval still opens one — including a destructive query on a write-protected connection."
        control={
          <Switch
            data-testid="mcp-skip-query-tabs"
            checked={settings.skipQueryTabs}
            onChange={ctrl.handleToggleSkipQueryTabs}
            ariaLabel="Run queries without a tab"
          />
        }
      />
      {/* The switch stays operable while this shows. A control that silently does nothing,
          with nothing on screen saying why, is what the overrides note below exists to stop
          happening to the rows above. */}
      {settings.skipQueryTabs && ctrl.queriesAlwaysAsk && (
        <p
          className="text-11 leading-snug text-foreground-tertiary"
          data-testid="mcp-skip-query-tabs-moot"
        >
          Queries are set to ask first, so each one already opens a tab for you to read — this takes
          effect once you allow them.
        </p>
      )}
      {/*
        THE EXCEPTIONS, stated by the section that states the rule.
        The control that writes one is in Tools, two levels of disclosure in — open the
        section, open the group — so a user reading "Reaching your databases: Ask first" had
        no way to know two of its tools were exempt. A rule whose exceptions are invisible
        from the rule is how someone comes to believe a setting is not being honoured.
        Named rather than counted: which tools is the only version of this anyone can act
        on, and there are at most a handful by construction — a user does not set fifty.
      */}
      {ctrl.toolOverrides.length > 0 && (
        <div
          className="flex items-start gap-2 text-11 text-foreground-tertiary"
          data-testid="mcp-tool-overrides-note"
        >
          <span className="flex-1">
            {ctrl.toolOverrides.length === 1
              ? 'One tool has its own answer'
              : `${ctrl.toolOverrides.length} tools have their own answer`}
            , ahead of the rows above:{' '}
            {ctrl.toolOverrides.map((entry, index) => (
              <span key={entry.tool}>
                {index > 0 && ', '}
                <span className="font-mono text-foreground-secondary">{entry.tool}</span>{' '}
                {entry.decision === 'ask' ? 'always asks' : 'never asks'}
              </span>
            ))}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => ctrl.handleClearToolOverrides()}
            data-testid="mcp-tool-overrides-clear"
          >
            Clear
          </Button>
        </div>
      )}
      {/* Only the row that reaches a server earns a warning. `appDelete` on Allow is a
          deliberate, recoverable-enough choice; this one hands over the database. */}
      {settings.toolPolicy.database === 'allow' && (
        <AlertBox variant="warning">
          <span data-testid="mcp-destructive-warning">
            Queries, copies and connection changes will run without asking — including any query an
            assistant writes, which Monghoul cannot inspect in advance. A MongoDB query is
            JavaScript that runs inside Monghoul, so this lets the assistant run code on this
            computer without asking.
          </span>
        </AlertBox>
      )}
    </FormSection>
  );
});
