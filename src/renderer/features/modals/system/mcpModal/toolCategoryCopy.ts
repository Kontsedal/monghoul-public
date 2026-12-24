/**
 * What each tool group is called, and what blocking it would cost. Raw category ids with a tool
 * count ask the user to know which tools live under `replica`, so every group gets a plain name and
 * one sentence written for the decision. Not `sidecar/mcp/toolInfo/toolCategories.ts`'s `CATEGORY_NOTES`, which
 * are prompt text for the model. `satisfies Record<ToolCategory, …>` makes a category without copy
 * a compile error.
 */

import type { ToolCategory } from '@shared/mcp/mcpCategories';

export interface ToolCategoryCopy {
  /** Sentence case, plain English, no jargon and no tool names. */
  title: string;
  /** One sentence. What an assistant could do with the group, phrased for the block decision. */
  description: string;
}

export const TOOL_CATEGORY_COPY = {
  essentials: {
    title: 'Queries and results',
    description:
      'Run queries, open tabs for them, read the results back and check what you decided about a request. The minimum an assistant needs to be any use at all.'
  },
  meta: {
    title: 'Tool loading',
    description: 'Lets an assistant see which groups exist and ask for one.'
  },
  schema: {
    title: 'Structure and maps',
    description:
      'Read a MongoDB collection’s fields, types, indexes and sizes, and read or build the map of how collections or tables reference each other.'
  },
  redis: {
    title: 'Redis keys',
    description: 'Scan the keys of a Redis database and read a key and its value. It reads only.'
  },
  tabs: {
    title: 'Tabs',
    description:
      'Open, close, duplicate and reorder tabs, reopen closed ones, and search what is in them.'
  },
  panels: {
    title: 'Split panels',
    description: 'Split the workspace into panels and move tabs between them. Layout only.'
  },
  windows: {
    title: 'Separate windows',
    description:
      'Move a tab into its own window, bring it back, and reposition the windows on screen.'
  },
  charts: {
    title: 'Charts',
    description: 'Turn the result of a query into a chart on its own tab.'
  },
  'connections-admin': {
    title: 'Saved connections',
    description:
      'Add a connection, dial one to check it answers, or delete one — which takes the credentials saved against it too.'
  },
  pinned: {
    title: 'Pinned items',
    description:
      'Pin MongoDB collections and PostgreSQL tables to the top of the sidebar, and unpin them.'
  },
  favorites: {
    title: 'Saved queries',
    description: 'Read your saved queries, add to them, and delete one.'
  },
  logs: {
    title: 'Operation log',
    description:
      'Read the history of queries that have run and how they went, and clear it. Your AI activity trail is never reachable this way.'
  },
  tasks: {
    title: 'Background tasks',
    description:
      'See imports, exports and copies that are running, follow their progress, and cancel one part-way.'
  },
  'clone-data': {
    title: 'Copying data',
    description:
      'Copy a MongoDB collection or a whole database onto another server, in the background. Reads the source and writes the target.'
  },
  themes: {
    title: 'Appearance',
    description: 'Create, edit and delete colour themes, and switch which one Monghoul is using.'
  },
  sidebar: {
    title: 'Sidebar',
    description:
      'Move around the connection tree, and organise it into folders. Nothing in a database is touched.'
  },
  replica: {
    title: 'Replica set status',
    description:
      'Read a MongoDB replica set’s membership, member health, and which node is primary.'
  }
} satisfies Record<ToolCategory, ToolCategoryCopy>;

/**
 * Falls back to the raw id rather than throwing. The `satisfies` above makes a missing entry a
 * build error, so this only ever fires for a category the SERVER knows about and this build does
 * not — an older renderer against a newer sidecar — and a row showing its id is better than a
 * switchboard that renders nothing.
 */
export function toolCategoryCopy(category: string): ToolCategoryCopy {
  return (
    (TOOL_CATEGORY_COPY as Record<string, ToolCategoryCopy>)[category] ?? {
      title: category,
      description: ''
    }
  );
}
