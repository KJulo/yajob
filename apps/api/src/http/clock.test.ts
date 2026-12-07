import { getEventListeners } from 'node:events';

import { describe, expect, it } from 'vitest';

import { systemClock } from './clock.js';

describe('systemClock.sleep', () => {
  it('resolves after the delay and removes its abort listener', async () => {
    const controller = new AbortController();

    await systemClock.sleep(5, controller.signal);

    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it("rejects with the signal's own reason, not a generic AbortError", async () => {
    const controller = new AbortController();
    const reason = new Error('run cancelled');

    const sleeping = systemClock.sleep(60_000, controller.signal);
    controller.abort(reason);

    await expect(sleeping).rejects.toBe(reason);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('rejects at once when the signal is already aborted', async () => {
    await expect(systemClock.sleep(60_000, AbortSignal.abort('early'))).rejects.toBe('early');
  });
});
