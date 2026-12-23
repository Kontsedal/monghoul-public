import type {
  RedisFormModel,
  RedisTestAnswer
} from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';

const SERVER_NAMES = { redis: 'Redis', valkey: 'Valkey' } as const;

/** The footer's short line of a Test: the server, its version and the database. */
export function redisTestLine(answer: RedisTestAnswer): string {
  return `Connected: ${SERVER_NAMES[answer.serverKind]} ${answer.serverVersion}, database ${answer.database}`;
}

/**
 * The body block of a passed Test: the user, the role, the
 * read-only guard and the server's notices. The footer has room for one short line only.
 */
export function RedisTestResult({ model }: { model: RedisFormModel }) {
  const state = model.testState;
  if (state.status !== 'succeeded') return null;
  const { answer } = state;
  const user = answer.user.name === '' ? 'default' : answer.user.name;
  return (
    <div
      role="status"
      ref={(element) => element?.scrollIntoView?.({ block: 'nearest' })}
      data-testid="connection-test-result"
    >
      <AlertBox variant="success" title={redisTestLine(answer)}>
        <ul className="space-y-0.5">
          <li>
            User {user}
            {answer.user.verified ? '' : ' (the server did not confirm it)'}, on a{' '}
            {answer.role === 'primary' ? 'primary' : 'replica'}.
          </li>
          {answer.guard && <li data-testid="connection-test-guard">{answer.guard.text}</li>}
          {answer.notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      </AlertBox>
    </div>
  );
}
