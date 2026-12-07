import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { readFixture, readJsonFixture } from './fixtures.js';

// Proves the fixture plumbing only. The real parsers and their tests come with the providers.
describe('fixtures', () => {
  it('loads and parses a GetOnBrd JSON fixture', async () => {
    const schema = z.object({
      data: z.array(
        z.object({
          id: z.string(),
          type: z.literal('job'),
          attributes: z.object({ title: z.string() }),
        }),
      ),
    });

    const response = schema.parse(await readJsonFixture('getonbrd', 'search-jobs.json'));

    expect(response.data.length).toBeGreaterThan(0);
    expect(response.data[0]?.attributes.title).toBe('React Front-end Developer');
  });

  it('loads a LinkedIn HTML fixture as text', async () => {
    const html = await readFixture(
      'linkedin',
      '2026-12-03-job-posting-4492735110-with-salary.html',
    );

    expect(html).toContain('<');
  });
});
