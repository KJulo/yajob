import { describe, expect, it, vi } from 'vitest';

import {
  type ApplicationsService,
  InvalidApplicationInputError,
} from '../modules/applications/index.js';
import type { JobOfferQueryService } from '../modules/discovery/index.js';
import { applyForJob, ApplyOfferNotFoundError } from './apply.js';

function createMocks() {
  const apply = vi.fn<ApplicationsService['apply']>();
  const findById = vi.fn<JobOfferQueryService['findById']>();
  const findAllByUrl = vi.fn<JobOfferQueryService['findAllByUrl']>();
  return {
    applications: { apply } as unknown as ApplicationsService,
    offers: { findById, findAllByUrl } as unknown as JobOfferQueryService,
    apply,
    findById,
    findAllByUrl,
  };
}

describe('applyForJob', () => {
  it.each(['', '   ', '\u00a0', 'text\u001btext', 'text\u202etext', 'text\u2028text'])(
    'validates note %j before looking up an unknown jobId',
    async (badNote) => {
      const { applications, offers, apply, findById, findAllByUrl } = createMocks();
      findById.mockResolvedValue(null);

      await expect(
        applyForJob(applications, offers, {
          jobId: 'unknown-job-id',
          status: 'applied',
          note: badNote,
        }),
      ).rejects.toSatisfy(
        (error: unknown) => error instanceof InvalidApplicationInputError && error.field === 'note',
      );

      expect(findById).not.toHaveBeenCalled();
      expect(findAllByUrl).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it('validates a bad note before looking up offers by URL', async () => {
    const { applications, offers, apply, findById, findAllByUrl } = createMocks();
    findAllByUrl.mockResolvedValue([]);

    await expect(
      applyForJob(applications, offers, {
        url: 'https://example.com/jobs/1',
        status: 'saved',
        note: 'bad\u001bnote',
      }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof InvalidApplicationInputError && error.field === 'note',
    );

    expect(findAllByUrl).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('looks up the offer and reports ApplyOfferNotFoundError when the note is valid', async () => {
    const { applications, offers, apply, findById } = createMocks();
    findById.mockResolvedValue(null);

    await expect(
      applyForJob(applications, offers, {
        jobId: 'unknown-job-id',
        status: 'applied',
        note: '  valid\r\nnote\tline  ',
      }),
    ).rejects.toBeInstanceOf(ApplyOfferNotFoundError);

    expect(findById).toHaveBeenCalledWith('unknown-job-id');
    expect(apply).not.toHaveBeenCalled();
  });
});
