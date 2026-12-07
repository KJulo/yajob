import { readdir } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { fixtureDir, readFixture, readJsonFixture } from './fixtures.js';

/** Trimmed text of the first element whose opening tag contains `marker`. */
function textAfter(html: string, marker: string): string | undefined {
  const start = html.indexOf(marker);
  if (start === -1) return undefined;
  const match = /^[^>]*>([^<]*)</.exec(html.slice(start));
  return match?.[1]?.trim();
}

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

  it('loads a LinkedIn HTML fixture', async () => {
    const html = await readFixture(
      'linkedin',
      '2026-12-03-job-posting-1000000011-with-salary.html',
    );

    expect(html).toContain(
      '<code id="decoratedJobPostingId" style="display: none"><!--"1000000011"-->',
    );
    expect(textAfter(html, 'class="top-card-layout__title')).toBe('Staff Frontend Engineer');
    expect(textAfter(html, 'class="salary compensation__salary"')).toBe(
      '€70,000.00/yr - €90,000.00/yr',
    );
  });

  // Fixtures are public, so they must not carry real job data (see CONTRIBUTING.md, "Fixtures").
  it('keeps real LinkedIn job IDs and logos out of the fixtures', async () => {
    const files = (await readdir(fixtureDir('linkedin'))).filter((file) => file.endsWith('.html'));
    expect(files).toHaveLength(3);

    for (const file of files) {
      const html = await readFixture('linkedin', file);
      const jobIds = [...html.matchAll(/urn:li:jobPosting:(\d+)/g)].map((match) => match[1]);

      expect(jobIds.length, file).toBeGreaterThan(0);
      // Synthetic job IDs are 10000000NN (see the fixtures README).
      expect(
        jobIds.every((id) => /^10000000\d\d$/.test(id ?? '')),
        file,
      ).toBe(true);
      expect(html, file).not.toContain('media.licdn.com');
    }
  });
});
