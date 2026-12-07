import { getEventListeners } from 'node:events';

import { describe, expect, it } from 'vitest';

import { FakeClock, flushPromises, ManualClock } from '../../test/http.js';
import { RateLimiter, SourceCoolingDownError } from './rate-limiter.js';

/** A task the test finishes by hand. */
function manualTask<T = string>() {
  const { promise, resolve } = Promise.withResolvers<T>();
  let started = false;
  return {
    run: () => {
      started = true;
      return promise;
    },
    finish: resolve,
    get started() {
      return started;
    },
  };
}

describe('RateLimiter', () => {
  it('starts tasks spaced by the minimum interval', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 1000, jitterMs: 0, maxConcurrency: 1 }, clock);
    const starts: number[] = [];

    await Promise.all(
      [1, 2, 3].map(() =>
        limiter.run(async () => {
          starts.push(clock.now());
          await Promise.resolve();
        }),
      ),
    );

    expect(starts).toEqual([0, 1000, 2000]);
  });

  it('does not wait when the interval has already passed', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 1000, jitterMs: 0, maxConcurrency: 1 }, clock);

    await limiter.run(() => Promise.resolve());
    clock.time += 5000;
    await limiter.run(() => Promise.resolve());

    expect(clock.sleeps).toEqual([]);
  });

  it('keeps at most maxConcurrency tasks in flight', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 0, jitterMs: 0, maxConcurrency: 2 }, clock);
    const tasks = [manualTask(), manualTask(), manualTask()];

    const runs = tasks.map((task) => limiter.run(task.run));
    await flushPromises();
    expect(tasks.map((task) => task.started)).toEqual([true, true, false]);

    tasks[1]?.finish('b');
    await flushPromises();
    expect(tasks[2]?.started).toBe(true);

    tasks[0]?.finish('a');
    tasks[2]?.finish('c');
    await expect(Promise.all(runs)).resolves.toEqual(['a', 'b', 'c']);
  });

  it('frees the slot when a task fails', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 0, jitterMs: 0, maxConcurrency: 1 }, clock);

    await expect(limiter.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(limiter.run(() => Promise.resolve('next'))).resolves.toBe('next');
  });

  it('holds every request back until deferUntil, which an earlier time never shortens', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 100, jitterMs: 0, maxConcurrency: 1 }, clock);

    await limiter.run(() => Promise.resolve());
    limiter.deferUntil(5000);
    limiter.deferUntil(1000);
    await limiter.run(() => Promise.resolve());

    expect(clock.sleeps).toEqual([5000]);
  });

  it('honors a deferral made while a caller is already sleeping for its spacing', async () => {
    const clock = new ManualClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 1000, jitterMs: 0, maxConcurrency: 2 }, clock);
    const running = manualTask();
    const late = manualTask();
    const after = manualTask();

    const runningDone = limiter.run(running.run);
    const lateDone = limiter.run(late.run);
    const afterDone = limiter.run(after.run);
    await flushPromises();
    // `late` sleeps until 1000 for its spacing; meanwhile `running` meets a 429.
    expect(clock.pendingSleeps).toBe(1);
    limiter.deferUntil(5000);

    await clock.advance(1000);
    expect(late.started).toBe(false);
    await clock.advance(3999);
    expect(late.started).toBe(false);
    await clock.advance(1);
    expect(late.started).toBe(true);
    // The spacing after the cooldown starts from the cooldown, not from the early wake-up.
    expect(after.started).toBe(false);
    running.finish('a');
    await clock.advance(999);
    expect(after.started).toBe(false);
    await clock.advance(1);
    expect(after.started).toBe(true);

    late.finish('b');
    after.finish('c');
    await expect(Promise.all([runningDone, lateDone, afterDone])).resolves.toEqual(['a', 'b', 'c']);
  });

  it('fails fast when the cooldown is longer than the caller accepts to wait', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 0, jitterMs: 0, maxConcurrency: 1 }, clock);
    limiter.deferUntil(300_000);

    const error = await limiter
      .run(() => Promise.resolve(), { maxCooldownWaitMs: 60_000 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SourceCoolingDownError);
    expect((error as SourceCoolingDownError).until).toBe(300_000);
    expect(clock.sleeps).toEqual([]);
    // A caller that accepts the wait gets through, and the next caller is not stuck.
    await expect(
      limiter.run(() => Promise.resolve('ok'), { maxCooldownWaitMs: 300_000 }),
    ).resolves.toBe('ok');
    expect(clock.sleeps).toEqual([300_000]);
  });

  it('lets a caller queued behind another waiter abort at once, keeping FIFO order', async () => {
    const clock = new ManualClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 0, jitterMs: 0, maxConcurrency: 1 }, clock);
    const blocker = manualTask();
    const head = manualTask();
    const tail = manualTask();
    const controller = new AbortController();
    const reason = new Error('cancelled by the caller');
    const order: string[] = [];

    const blocking = limiter.run(blocker.run);
    // `head` waits for the slot; `aborted` and `tail` wait behind it in the queue.
    const headDone = limiter.run(async () => {
      order.push('head');
      return head.run();
    });
    const aborted = limiter.run(() => Promise.resolve('never'), { signal: controller.signal });
    const tailDone = limiter.run(async () => {
      order.push('tail');
      return tail.run();
    });
    await flushPromises();

    controller.abort(reason);
    // Rejected with the caller's own reason while `blocker` still runs, and nothing leaks.
    await expect(aborted).rejects.toBe(reason);
    expect(blocker.started).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);

    blocker.finish('blocker');
    await flushPromises();
    head.finish('head');
    await flushPromises();
    tail.finish('tail');
    await expect(Promise.all([blocking, headDone, tailDone])).resolves.toEqual([
      'blocker',
      'head',
      'tail',
    ]);
    expect(order).toEqual(['head', 'tail']);
  });

  it('rejects with the reason when aborted while waiting for a slot or sleeping', async () => {
    const clock = new ManualClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 1000, jitterMs: 0, maxConcurrency: 1 }, clock);
    const blocker = manualTask();
    const blocking = limiter.run(blocker.run);
    const forSlot = new AbortController();

    const waitingForSlot = limiter.run(() => Promise.resolve(), { signal: forSlot.signal });
    await flushPromises();
    forSlot.abort('slot reason');
    await expect(waitingForSlot).rejects.toBe('slot reason');

    blocker.finish('done');
    await blocking;
    const forSleep = new AbortController();
    const sleeping = limiter.run(() => Promise.resolve(), { signal: forSleep.signal });
    await flushPromises();
    expect(clock.pendingSleeps).toBe(1);
    forSleep.abort('sleep reason');
    await expect(sleeping).rejects.toBe('sleep reason');
    expect(clock.pendingSleeps).toBe(0);
    expect(getEventListeners(forSlot.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(forSleep.signal, 'abort')).toHaveLength(0);
  });

  it('rejects with the reason of a signal that is already aborted', async () => {
    const limiter = new RateLimiter(
      { minIntervalMs: 0, jitterMs: 0, maxConcurrency: 1 },
      new FakeClock(0),
    );

    await expect(
      limiter.run(() => Promise.resolve(), { signal: AbortSignal.abort('early') }),
    ).rejects.toBe('early');
  });
});
