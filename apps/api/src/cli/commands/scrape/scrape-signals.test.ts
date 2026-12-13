import { describe, expect, it } from 'vitest';
import { ScrapeSignals } from './scrape.command.js';

describe('ScrapeSignals', () => {
  it('registers and removes both process listeners', () => {
    const beforeInt = process.listeners('SIGINT');
    const beforeTerm = process.listeners('SIGTERM');
    const dispose = new ScrapeSignals().listen(() => undefined);
    try {
      expect(process.listeners('SIGINT')).toHaveLength(beforeInt.length + 1);
      expect(process.listeners('SIGTERM')).toHaveLength(beforeTerm.length + 1);
    } finally {
      dispose();
    }
    expect(process.listeners('SIGINT')).toEqual(beforeInt);
    expect(process.listeners('SIGTERM')).toEqual(beforeTerm);
  });
});
