import { describe, expect, it } from 'vitest';

import { FakeClock } from '../../test/http.js';
import { RateLimiter } from './rate-limiter.js';

/** A task the test finishes by hand. */
function manualTask() {
  const { promise, resolve } = Promise.withResolvers<string>();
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

/** Lets pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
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
    await flush();
    expect(tasks.map((task) => task.started)).toEqual([true, true, false]);

    tasks[1]?.finish('b');
    await flush();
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

  it('holds every request back until deferUntil', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 100, jitterMs: 0, maxConcurrency: 1 }, clock);

    await limiter.run(() => Promise.resolve());
    limiter.deferUntil(5000);
    limiter.deferUntil(1000); // An earlier time never shortens the wait.
    await limiter.run(() => Promise.resolve());

    expect(clock.sleeps).toEqual([5000]);
  });

  it('rejects a queued task when its signal aborts, and lets the next one through', async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ minIntervalMs: 0, jitterMs: 0, maxConcurrency: 1 }, clock);
    const blocker = manualTask();
    const controller = new AbortController();
    const after = manualTask();

    const blocking = limiter.run(blocker.run);
    const aborted = limiter.run(() => Promise.resolve('never'), controller.signal);
    const next = limiter.run(after.run);
    await flush();
    controller.abort();

    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    blocker.finish('done');
    await flush();
    expect(after.started).toBe(true);
    after.finish('next');
    await expect(Promise.all([blocking, next])).resolves.toEqual(['done', 'next']);
  });
});
