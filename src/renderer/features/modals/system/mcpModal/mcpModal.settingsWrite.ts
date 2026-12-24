import type { MCPToolPolicy } from '@shared/mcp/mcpApprovals';
import type { MCPScope } from '@shared/mcp/mcpScope';
import type { MCPActivityArgsMode, MCPSettings } from './mcpModal.types';

/** Without `reviewModeEnabled`, which cannot express the three-row policy. */
export type MCPSettingsWrite = {
  enabled?: boolean;
  port?: number | null;
  scope?: MCPScope;
  toolPolicy?: MCPToolPolicy;
  activityArgsMode?: MCPActivityArgsMode;
  blockedCategories?: string[];
  blockedTools?: string[];
  /** The marks of the switch rewrite: a decision clears one. */
  toolsToReview?: string[];
  skipQueryTabs?: boolean;
};

/** The choices a first setup holds until Start writes them with the enable. */
export type SetupDraft = Partial<
  Pick<MCPSettings, 'scope' | 'blockedCategories' | 'blockedTools' | 'toolsToReview' | 'toolPolicy'>
>;

/** How a change of the modal is kept. */
export interface SettingsWriter {
  /** In setup a change joins the draft and nothing is written; `true` when it did. */
  drafted: (change: SetupDraft) => boolean;
  /** Writes at once; a failure toasts and puts the switch back. */
  writeSettings: (vars: MCPSettingsWrite) => Promise<void>;
}
