import { execFileSync } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import {
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ApplicationsService,
  ApplicationStatus,
  InvalidStatusTransitionError,
} from '../../../modules/applications/index.js';
import { JobOfferQueryService } from '../../../modules/discovery/index.js';
import { ApplyCommand, StatusCommand } from './applications.command.js';

describe('StatusCommand', () => {
  it('reports an unknown source status as having no allowed transitions', async () => {
    const service = {
      changeStatus: vi
        .fn()
        .mockRejectedValue(
          new InvalidStatusTransitionError(
            'unknown' as ApplicationStatus,
            ApplicationStatus.applied,
          ),
        ),
    } as unknown as ApplicationsService;
    const command = new StatusCommand(service, {} as CliOutput);
    await expect(command.run(['id', 'applied'])).rejects.toBeInstanceOf(CliError);
    await expect(command.run(['id', 'applied'])).rejects.toThrow(
      'Allowed next: none (final status).',
    );
  });
});

describe('ApplyCommand linking', () => {
  function setup() {
    const application = {
      id: 'app',
      jobOfferId: null,
      url: 'https://example.com/job',
      status: ApplicationStatus.saved,
      createdAt: new Date(),
      title: null,
      company: null,
    };
    const offer = {
      id: 'offer',
      url: application.url,
      title: 'Dev',
      company: 'Acme',
      source: 'board',
    };
    const service = {
      list: vi.fn().mockResolvedValue([application]),
      linkJobOffer: vi.fn().mockResolvedValue({
        ...application,
        jobOfferId: offer.id,
        title: offer.title,
        company: offer.company,
      }),
      changeStatus: vi.fn(),
      addNote: vi.fn(),
    };
    const line = vi.fn();
    const command = new ApplyCommand(
      service as unknown as ApplicationsService,
      { findById: vi.fn().mockResolvedValue(offer) } as unknown as JobOfferQueryService,
      { line } as unknown as CliOutput,
    );
    return { command, service, line };
  }

  it('reports a linked application before a status failure and gives a recovery command', async () => {
    const { command, service, line } = setup();
    service.changeStatus.mockRejectedValue(new Error('status failed'));
    await expect(command.run(['offer'])).rejects.toThrow(
      'Linked application app to job offer offer, but changing the status failed: status failed. Finish with: yajob status app applied',
    );
    expect(line).toHaveBeenCalledWith(
      'Linked existing application app to job offer offer: Dev at Acme',
    );
  });

  it('reports a linked application before a note failure and gives a recovery command', async () => {
    const { command, service, line } = setup();
    service.addNote.mockRejectedValue(new Error('note failed'));
    await expect(command.run(['offer'], { status: 'saved', note: '-10% counter' })).rejects.toThrow(
      "Linked application app to job offer offer, but adding the note failed: note failed. Finish with: yajob note app -- '-10% counter'",
    );
    expect(line).toHaveBeenCalledWith(
      'Linked existing application app to job offer offer: Dev at Acme',
    );
  });

  it('includes the pending note command when the status step fails', async () => {
    const { command, service } = setup();
    service.changeStatus.mockRejectedValue(new Error('status failed'));
    await expect(command.run(['offer'], { note: 'follow up' })).rejects.toThrow(
      "Finish with: yajob status app applied && yajob note app -- 'follow up'",
    );
    expect(service.addNote).not.toHaveBeenCalled();
  });

  it('quotes a note so a POSIX shell passes it back unchanged', async () => {
    const { command, service } = setup();
    service.addNote.mockRejectedValue(new Error('note failed'));
    const note = `a "double" $VAR \`backtick\` it's ok`;
    let message = '';
    try {
      await command.run(['offer'], { status: 'saved', note });
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      message = (error as Error).message;
    }
    const prefix = 'Finish with: yajob note app -- ';
    expect(message).toContain(prefix);
    const argument = message.slice(message.indexOf(prefix) + prefix.length);
    expect(execFileSync('sh', ['-c', `printf %s ${argument}`], { encoding: 'utf8' })).toBe(note);
  });

  it('maps an application deleted during linking to the existing missing message', async () => {
    const { command, service } = setup();
    service.linkJobOffer.mockRejectedValue(new ApplicationNotFoundError('app'));
    await expect(command.run(['offer'])).rejects.toThrow('No application with id "app".');
  });

  it.each(['status', 'note'])(
    'preserves missing application errors when %s fails',
    async (step) => {
      const { command, service } = setup();
      if (step === 'status')
        service.changeStatus.mockRejectedValue(new ApplicationNotFoundError('app'));
      else service.addNote.mockRejectedValue(new ApplicationNotFoundError('app'));
      await expect(
        command.run(['offer'], step === 'status' ? {} : { status: 'saved', note: 'test' }),
      ).rejects.toThrow('No application with id "app".');
    },
  );

  it.each([
    ['already-linked', 'Application app was linked to another job offer meanwhile; try again.'],
    ['offer-taken', 'Job offer "offer" already has an application.'],
  ] as const)('reports the %s race using the appropriate id', async (reason, message) => {
    const { command, service } = setup();
    service.linkJobOffer.mockRejectedValue(
      new ApplicationJobOfferConflictError(reason, 'another-offer', 'app'),
    );
    await expect(command.run(['offer'])).rejects.toThrow(message);
  });
});
