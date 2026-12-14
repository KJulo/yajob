import { jobSource, type JobSourceMetadata } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import type { JobProviderRegistry } from '../../../modules/discovery/index.js';
import { CliOutput } from '../../cli-output.js';
import { SourcesCommand } from './sources.command.js';

describe('SourcesCommand', () => {
  it('sanitizes the URL column with sanitizeTerminalUrl', async () => {
    const metadata: JobSourceMetadata = {
      source: jobSource('test-board'),
      displayName: 'Test  Board',
      url: 'https://example.com/board\u200D\u200C\u001b[31m\uD800',
      restriction: null,
      serverFilters: [],
      staleAfterHours: null,
    };
    const registry = {
      sources: () => [{ metadata, enabled: true }],
    } as unknown as JobProviderRegistry;

    let stdout = '';
    const output = new CliOutput({
      out: (text) => {
        stdout += text;
      },
      err: () => undefined,
    });

    await new SourcesCommand(registry, output).run();

    expect(stdout.trimEnd().split('\n')).toEqual([
      'SOURCE      NAME        STATUS   URL                                                          NOTES',
      'test-board  Test Board  enabled  https://example.com/board%E2%80%8D%E2%80%8C%1B[31m%EF%BF%BD',
    ]);
  });
});
