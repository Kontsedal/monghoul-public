import { redisWriteConfirm } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import type { Meta, StoryObj } from '@storybook/react';
import {
  CONNECTIONS,
  MCP_SETTINGS_ON,
  PENDING_APPROVALS,
  profileRoutesOf,
  SESSIONS_REDIS,
  SESSIONS_REDIS_ID,
  SESSIONS_REDIS_SUMMARY
} from '../../../.storybook/fixtures';
import {
  REDIS_CONSOLE_EMPTY,
  REDIS_CONSOLE_REVIEW,
  REDIS_CONSOLE_REVIEW_PROTECTED,
  REDIS_CONSOLE_REVIEW_WRITE,
  REDIS_CONSOLE_TYPED
} from '../../../.storybook/fixtures/workspacesRedisConsole';
import {
  REDIS_CONSOLE_BLOCK_FAILED,
  REDIS_CONSOLE_CHART,
  REDIS_CONSOLE_CUT,
  REDIS_CONSOLE_EMPTY_WAIT,
  REDIS_CONSOLE_ERROR,
  REDIS_CONSOLE_INTEGER,
  REDIS_CONSOLE_NOT_SAVED,
  REDIS_CONSOLE_PREVIOUS,
  REDIS_CONSOLE_RAW,
  REDIS_CONSOLE_REFUSED,
  REDIS_CONSOLE_STOPPED,
  REDIS_CONSOLE_TABLE,
  REDIS_CONSOLE_TREE,
  REDIS_CONSOLE_UNKNOWN,
  REDIS_CONSOLE_WRITE
} from '../../../.storybook/fixtures/workspacesRedisConsoleResults';
import { click, confirm, wait } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';
// The tool's own card builders, which are pure. Relative, because the client
// tests resolve no `@sidecar` alias.
import { summarizeMCPArgs } from '../../sidecar/mcp/activity/mcpArgsSummary';
import {
  presentTool,
  redisReviewStatement,
  redisReviewSummary
} from '../../sidecar/mcp/toolInfo/toolPresenters';

/**
 * The Redis command console: the toolbar over the editor and the
 * result area, as the tab shows a restored console, and each kind of stored result.
 */
const meta: Meta = { title: 'Redis Console', ...fullscreen };
export default meta;

/** The `Sessions` Redis profile beside the connections. */
const CONSOLE_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SESSIONS_REDIS_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SESSIONS_REDIS_ID
      ? SESSIONS_REDIS
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** A new console: Run is off until a command is typed. */
export const Empty: StoryObj = scene({ workspace: REDIS_CONSOLE_EMPTY, world: CONSOLE_WORLD });

/**
 * Three commands: the band under the one at the cursor, a Run button in the margin of each, and
 * the refused KEYS with its mark and no Run button.
 */
export const Typed: StoryObj = scene({
  workspace: REDIS_CONSOLE_TYPED,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** HGETALL's map in the result grid by its keys. */
export const Table: StoryObj = scene({
  workspace: REDIS_CONSOLE_TABLE,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** XRANGE's nested entries in the tree. */
export const Tree: StoryObj = scene({
  workspace: REDIS_CONSOLE_TREE,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** GET's string in the Raw view, with its kind and size. */
export const Raw: StoryObj = scene({
  workspace: REDIS_CONSOLE_RAW,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** LLEN's integer, every digit kept. */
export const Integer: StoryObj = scene({
  workspace: REDIS_CONSOLE_INTEGER,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** The server's WRONGTYPE error in the Command Error panel. */
export const ServerError: StoryObj = scene({
  workspace: REDIS_CONSOLE_ERROR,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** KEYS, refused before it was sent, with the reason. */
export const Refused: StoryObj = scene({
  workspace: REDIS_CONSOLE_REFUSED,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A stop the server did not confirm, with the notice of what it may still do. */
export const Stopped: StoryObj = scene({
  workspace: REDIS_CONSOLE_STOPPED,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A list cut at the item limit: the notices, the cut strip and the badge. */
export const Cut: StoryObj = scene({
  workspace: REDIS_CONSOLE_CUT,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A cut block time with no entry: the words say why the reply is empty. */
export const EmptyWait: StoryObj = scene({
  workspace: REDIS_CONSOLE_EMPTY_WAIT,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** The Export menu of a nested reply: JSON only, in the reply's words. */
export const ExportMenu: StoryObj = scene({
  workspace: REDIS_CONSOLE_TREE,
  world: CONSOLE_WORLD,
  steps: [wait(800), click('[title="Export results"]'), wait(300)]
});

/** HGETALL's counters as a bar chart: the numeric text reads as numbers. */
export const Chart: StoryObj = scene({
  workspace: REDIS_CONSOLE_CHART,
  world: CONSOLE_WORLD,
  steps: [wait(1200)]
});

/** A connection that does not save command results: the words say why the panel is empty. */
export const NotSaved: StoryObj = scene({
  workspace: REDIS_CONSOLE_NOT_SAVED,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/**
 * A pending review of an assistant's Redis command, built with the tool's own builders: the
 * summary, the title and the preview are what `redisQueryExecute.ts` and `queryReviews.ts` give
 * the card, so the scene cannot drift from the tool. The hints and the notice are
 * the tool's inputs, from the console's own labels.
 */
function redisReview(review: {
  text: string;
  command: string;
  write: boolean;
  destructiveHints?: string[];
  writeProtected?: boolean;
  /** The confirmation digest the review was asked with; the console compares its text's. */
  reviewDigest?: string;
}) {
  const connectionName = 'Sessions';
  const database = '0';
  const destructive = (review.destructiveHints ?? []).length > 0;
  const args = {
    operationId: 'op-redis-review',
    connectionId: SESSIONS_REDIS_ID,
    dbName: database,
    code: review.text,
    providerId: 'redis'
  };
  const argsPreview = summarizeMCPArgs('query_execute', args, 'summary').summary;
  return {
    ...PENDING_APPROVALS[0]!,
    id: 'apr-redis-review',
    toolName: 'query_execute',
    risk: destructive ? ('destructive' as const) : ('write' as const),
    summary: redisReviewSummary({
      command: review.command,
      write: review.write,
      destructive,
      connectionName,
      database
    }),
    presentation:
      presentTool('query_execute', {
        args: argsPreview,
        connectionName,
        dbName: database,
        statement: redisReviewStatement(review.command, review.write)
      }) ?? undefined,
    // The card's preview is the log's line: keys in redis-cli quoting, a value as its size.
    argsPreview,
    tabId: 'tab-redis-review',
    operationId: 'op-redis-review',
    connectionId: SESSIONS_REDIS_ID,
    connectionName,
    dbName: database,
    destructiveHints: review.destructiveHints,
    writeProtection: review.writeProtected
      ? { connectionName, target: database, scope: 'database' as const }
      : undefined,
    ...(review.reviewDigest === undefined
      ? {}
      : { reviewDigest: review.reviewDigest, configRevision: 1 })
  };
}

/** Opens the AI panel on the request, as the banner's Review button does, so the card shows. */
const OPEN_THE_CARD = [wait(800), click('[data-testid="review-banner-review"]'), wait(600)];

/**
 * An assistant's read under review: the review banner over the console,
 * with no copy, and the Run button held while the review waits.
 */
export const UnderReview: StoryObj = scene({
  workspace: REDIS_CONSOLE_REVIEW,
  world: {
    ...CONSOLE_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      redisReview({ text: 'HGETALL session:7f3a', command: 'HGETALL', write: false })
    ]
  },
  steps: [wait(800)]
});

/**
 * The read under review after the user edited the console: the banner's "You
 * edited this" note, because the digest of the console's text is not the one the review was asked
 * with. The card's preview is redacted, so the console tells the edit by the digest.
 */
export const UnderReviewEdited: StoryObj = scene({
  workspace: REDIS_CONSOLE_REVIEW,
  world: {
    ...CONSOLE_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      redisReview({
        text: 'HGETALL session:7f3a',
        command: 'HGETALL',
        write: false,
        // The digest of a text the console no longer holds.
        reviewDigest: 'digest-of-the-text-the-assistant-sent'
      })
    ]
  },
  steps: [wait(800)]
});

/**
 * An assistant's destructive write under review: the review banner's
 * destructive badge over the console, and the panel's card with the reason the console's review
 * gives, as plain text, beside the exact text in the console.
 */
export const UnderReviewWrite: StoryObj = scene({
  workspace: REDIS_CONSOLE_REVIEW_WRITE,
  world: {
    ...CONSOLE_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      redisReview({
        text: 'DEL session:1 session:2',
        command: 'DEL',
        write: true,
        destructiveHints: [REDIS_REVIEW_LABELS['del-many']]
      })
    ]
  },
  steps: OPEN_THE_CARD
});

/**
 * An assistant's write to a write-protected connection under review: the
 * panel's card with the protection notice and the tick, and Approve held until the override is
 * ticked. The banner says Write-protected, not Permanent.
 */
export const UnderReviewProtected: StoryObj = scene({
  workspace: REDIS_CONSOLE_REVIEW_PROTECTED,
  world: {
    ...CONSOLE_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      redisReview({
        text: 'SET session:1 logged-in',
        command: 'SET',
        write: true,
        writeProtected: true
      })
    ]
  },
  steps: OPEN_THE_CARD
});

/** A reply of an older text: the Previous result badge. */
export const PreviousResult: StoryObj = scene({
  workspace: REDIS_CONSOLE_PREVIOUS,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** HSET of a field that existed: the server's 0 and the Committed badge. */
export const WriteCommitted: StoryObj = scene({
  workspace: REDIS_CONSOLE_WRITE,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A block with a failed command: each reply, the warning and Partly failed. */
export const WriteBlockPartlyFailed: StoryObj = scene({
  workspace: REDIS_CONSOLE_BLOCK_FAILED,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A write whose reply never came: Write outcome unknown, with Copy and no Retry. */
export const WriteUnknown: StoryObj = scene({
  workspace: REDIS_CONSOLE_UNKNOWN,
  world: CONSOLE_WORLD,
  steps: [wait(800)]
});

/** A destructive write: MongoDB's confirm with the reason and the exact bytes. */
export const WriteDestructiveConfirm: StoryObj = scene({
  workspace: REDIS_CONSOLE_WRITE,
  world: CONSOLE_WORLD,
  steps: [
    confirm(
      redisWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: 'DEL session:9f2c cart:7',
        command: 'DEL',
        commands: 1,
        commandNames: ['DEL'],
        keyCount: 2,
        reasons: ['del-many'],
        reasonLabels: ['DEL or UNLINK of more than one key'],
        writeProtected: false,
        connectionName: 'Sessions',
        database: '0'
      })
    )
  ]
});

/** A block on a write-protected connection: MongoDB's question and the block's count. */
export const WriteProtectedConfirm: StoryObj = scene({
  workspace: REDIS_CONSOLE_WRITE,
  world: CONSOLE_WORLD,
  steps: [
    confirm(
      redisWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: 'MULTI\nHSET user:1 name Ada\nEXPIRE user:1 3600\nEXEC',
        command: 'MULTI',
        commands: 4,
        commandNames: ['HSET', 'EXPIRE'],
        keyCount: 1,
        reasons: [],
        reasonLabels: [],
        writeProtected: true,
        connectionName: 'Sessions',
        database: '0'
      })
    )
  ]
});
