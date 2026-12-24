/**
 * Tests for the predicate-driven child helper, the second of the two attach shapes next to
 * `attachOnce`.
 *
 * `attachOnce` moves a lifetime; this one deliberately does NOT. It exists so a feature rendered
 * under `{condition && <Panel/>}` can have its controller owned by the tree while keeping the
 * exact construct/dispose points the React mount gave it. Every claim that makes that true is
 * pinned here rather than in the five parents that call it:
 *
 * 1. **Absent while the predicate is false**, present while it is true, and back to absent,
 *    i.e. a real dispose, not a hide.
 * 2. **A fresh instance each time the predicate comes back true**, which is what "the draft
 *    is discarded when the panel closes" means in practice.
 * 3. **Props are peeked at construction**, once.
 * 4. **No churn** on a write that leaves the predicate unchanged, the property that keeps
 *    this cheap enough to put on a hot signal.
 * 5. **Disposed with the parent.**
 * 6. **The member moves in the same turn as the predicate.** The reconcile is a synchronous
 *    effect. The other cases flush after moving the predicate; the flush does no harm.
 */
import { type Ctx, computed, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { attachWhen } from '@renderer/platform/attachWhen';
import { describe, expect, it } from 'vitest';

const log = {
  constructed: 0,
  disposed: 0,
  seeds: [] as string[],
  reset() {
    this.constructed = 0;
    this.disposed = 0;
    this.seeds = [];
  }
};

interface ChildProps {
  seed: string;
}

const childController = defineController((ctx: Ctx, props: ChildProps) => {
  log.constructed++;
  log.seeds.push(props.seed);
  ctx.onDispose(() => {
    log.disposed++;
  });
  return { seed: props.seed, draft: signal('') };
});

/** Drives the predicate and the seed from outside, the way a real parent's state does. */
function build() {
  log.reset();
  const show = signal(false);
  const seed = signal('first');
  const unrelated = signal(0);

  const hostController = defineController((ctx: Ctx) => {
    const member = attachWhen(ctx, childController, {
      when: () => show.value,
      props: () => ({ seed: seed.peek() })
    });
    // Tracked by nothing the helper reads — proves an unrelated write does not churn.
    const noise = computed(() => unrelated.value);
    return { member, noise };
  });

  const host = createTestController(hostController, {
    deps: {} as never,
    props: undefined as never
  });
  return { host, show, seed, unrelated };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe('attachWhen', () => {
  it('builds nothing while the predicate is false', async () => {
    const { host } = build();
    await flush();

    expect(host.api.member.value).toBeNull();
    expect(log.constructed).toBe(0);
  });

  it('builds the child when the predicate turns true and disposes it when it turns false', async () => {
    const { host, show } = build();

    show.set(true);
    await flush();
    expect(host.api.member.value).not.toBeNull();
    expect(log.constructed).toBe(1);

    show.set(false);
    await flush();
    expect(host.api.member.value).toBeNull();
    // A real dispose, not a hide — this is what "the panel's state resets" rests on.
    expect(log.disposed).toBe(1);
  });

  it('mints a fresh instance every time the predicate comes back', async () => {
    const { host, show } = build();

    show.set(true);
    await flush();
    const first = host.api.member.value;
    first?.draft.set('half-typed');

    show.set(false);
    await flush();
    show.set(true);
    await flush();

    const second = host.api.member.value;
    expect(second).not.toBe(first);
    expect(second?.draft.peek()).toBe('');
    expect(log.constructed).toBe(2);
  });

  it('peeks the props at construction, and only then', async () => {
    const { host, show, seed } = build();

    show.set(true);
    await flush();
    expect(host.api.member.value?.seed).toBe('first');

    // A later move is NOT re-applied to the living member…
    seed.set('second');
    await flush();
    expect(host.api.member.value?.seed).toBe('first');

    // …but the NEXT construction reads it.
    show.set(false);
    await flush();
    show.set(true);
    await flush();
    expect(host.api.member.value?.seed).toBe('second');
    expect(log.seeds).toEqual(['first', 'second']);
  });

  it('does not churn the member on a write the predicate ignores', async () => {
    const { host, show, unrelated } = build();
    show.set(true);
    await flush();
    const before = host.api.member.value;

    unrelated.set(1);
    unrelated.set(2);
    await flush();

    expect(host.api.member.value).toBe(before);
    expect(log.constructed).toBe(1);
    expect(log.disposed).toBe(0);
  });

  it('builds and disposes the member in the same turn as the predicate write', () => {
    const { host, show } = build();

    show.set(true);
    expect(host.api.member.value).not.toBeNull();
    expect(log.constructed).toBe(1);

    show.set(false);
    expect(host.api.member.value).toBeNull();
    expect(log.disposed).toBe(1);
  });

  it('disposes the child with the parent', async () => {
    const { host, show } = build();
    show.set(true);
    await flush();

    host.dispose();

    expect(log.disposed).toBe(1);
  });
});
