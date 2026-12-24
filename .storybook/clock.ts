/**
 * The stories' clock: every story runs on 2026-10-31, the day its fixtures describe. The fixtures
 * are records of past events shown as relative stamps, which would age a day every day ("68d ago",
 * "May have changed"). The preview shifts `Date` back to `FIXTURE_NOW` before any story loads; time
 * still flows, so deadlines and timers work. Only the preview imports this; patching `Date` in the
 * client tests would move their clocks.
 */
import { FIXTURE_NOW } from './fixtures/clock';

const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
const offset = realNow() - FIXTURE_NOW;

const storyNow = () => realNow() - offset;

/**
 * A `Date` whose no-argument form and `now()` read the story clock. A `Proxy` keeps the real
 * prototype, so `instanceof Date` and every method stay the browser's own.
 */
const StoryDate = new Proxy(RealDate, {
  construct(target, args: unknown[], newTarget) {
    return args.length === 0
      ? Reflect.construct(target, [storyNow()], newTarget)
      : Reflect.construct(target, args, newTarget);
  },
  apply(target) {
    // `Date()` called as a function returns the current time as a string.
    return new target(storyNow()).toString();
  },
  get(target, key, receiver) {
    if (key === 'now') return storyNow;
    return Reflect.get(target, key, receiver);
  }
});

globalThis.Date = StoryDate;
