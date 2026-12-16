import { describe, expect, it, vi } from 'vitest';
import { CliOutput } from '../../cli-output.js';
import {
  ApplicationsService,
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  DuplicateApplicationError,
  InvalidStatusTransitionError,
  JobOfferNotFoundError,
  type ApplicationStatus,
} from '../../../modules/applications/index.js';
import { JobOfferQueryService } from '../../../modules/discovery/index.js';
import { ApplyCommand, StatusCommand } from './applications.command.js';

describe('commands', () => {
  it('reports an unknown source status', async () => {
    const service = {
      changeStatus: vi
        .fn()
        .mockRejectedValue(
          new InvalidStatusTransitionError('unknown' as ApplicationStatus, 'applied'),
        ),
    } as unknown as ApplicationsService;
    await expect(
      new StatusCommand(service, {} as CliOutput).run(['id', 'applied']),
    ).rejects.toThrow('Allowed next: none (final status).');
  });
  it('calls apply once and prints the linked status', async () => {
    const offer = {
      id: 'offer',
      url: 'https://example.com/job',
      title: 'Dev',
      company: 'Acme',
      source: 'board',
    };
    const apply = vi.fn().mockResolvedValue({
      kind: 'linked',
      application: { ...offer, id: 'app', jobOfferId: offer.id, status: 'applied' },
      statusChange: { from: 'saved', to: 'applied' },
    });
    const line = vi.fn();
    const command = new ApplyCommand(
      { apply } as unknown as ApplicationsService,
      { findById: vi.fn().mockResolvedValue(offer) } as unknown as JobOfferQueryService,
      { line } as unknown as CliOutput,
    );
    await command.run(['offer'], { note: 'hello' });
    expect(apply).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledWith({
      url: offer.url,
      status: 'applied',
      note: 'hello',
      offer: {
        jobOfferId: offer.id,
        title: offer.title,
        company: offer.company,
        source: offer.source,
      },
    });
    expect(line).toHaveBeenCalledWith(
      'Linked existing application app to job offer offer: Dev at Acme',
    );
    expect(line).toHaveBeenCalledWith('Application app: saved → applied');
  });
  it.each([false, true])('prints a created application with offer owner: %s', async (hasOwner) => {
    const offer = {
      id: 'offer',
      url: 'https://example.com/job',
      title: 'Dev',
      company: 'Acme',
      source: 'board',
    };
    const application = {
      id: 'app',
      url: offer.url,
      jobOfferId: hasOwner ? null : offer.id,
      title: offer.title,
      company: offer.company,
      status: 'applied',
    };
    const apply = vi.fn().mockResolvedValue({
      kind: 'created',
      application,
      ...(hasOwner && { offerOwner: { id: 'old', status: 'withdrawn' } }),
    });
    const line = vi.fn();
    const command = new ApplyCommand(
      { apply } as unknown as ApplicationsService,
      { findById: vi.fn().mockResolvedValue(offer) } as unknown as JobOfferQueryService,
      { line } as unknown as CliOutput,
    );
    await command.run(['offer']);
    expect(line).toHaveBeenNthCalledWith(
      1,
      `Created application app (applied): ${hasOwner ? offer.url : 'Dev at Acme'}`,
    );
    if (hasOwner)
      expect(line).toHaveBeenNthCalledWith(
        2,
        'Not linked: job offer offer belongs to the earlier application old (withdrawn).',
      );
    expect(line).toHaveBeenCalledTimes(hasOwner ? 2 : 1);
  });
  it('prints the status kept after linking', async () => {
    const offer = {
      id: 'offer',
      url: 'https://example.com/job',
      title: 'Dev',
      company: 'Acme',
      source: 'board',
    };
    const apply = vi.fn().mockResolvedValue({
      kind: 'linked',
      application: { ...offer, id: 'app', jobOfferId: offer.id, status: 'interviewing' },
      statusKept: 'interviewing',
    });
    const line = vi.fn();
    const command = new ApplyCommand(
      { apply } as unknown as ApplicationsService,
      { findById: vi.fn().mockResolvedValue(offer) } as unknown as JobOfferQueryService,
      { line } as unknown as CliOutput,
    );
    await command.run(['offer']);
    expect(line).toHaveBeenNthCalledWith(
      1,
      'Linked existing application app to job offer offer: Dev at Acme',
    );
    expect(line).toHaveBeenNthCalledWith(
      2,
      'Application app stays interviewing; it cannot move to applied.',
    );
    expect(line).toHaveBeenCalledTimes(2);
  });
  it.each([
    [new ApplicationNotFoundError('app'), 'No application with id "app".'],
    [
      new ApplicationJobOfferConflictError('already-linked', 'other', 'app', 'offer'),
      'Application app was linked to another job offer meanwhile; try again.',
    ],
    [
      new ApplicationJobOfferConflictError('offer-taken', 'offer', 'app'),
      'Job offer "offer" already has an application.',
    ],
    [new JobOfferNotFoundError('offer'), 'No job offer with id "offer".'],
    [new DuplicateApplicationError('url', 'app'), 'Application app already exists for this URL.'],
    [
      new DuplicateApplicationError('offer', 'app', 'offer'),
      'Job offer "offer" already has application app.',
    ],
  ])('maps apply errors: %s', async (error, message) => {
    const apply = vi.fn().mockRejectedValue(error);
    const command = new ApplyCommand(
      { apply } as unknown as ApplicationsService,
      { findAllByUrl: vi.fn().mockResolvedValue([]) } as unknown as JobOfferQueryService,
      {} as CliOutput,
    );
    await expect(command.run(['https://example.com'])).rejects.toThrow(message);
  });
});
