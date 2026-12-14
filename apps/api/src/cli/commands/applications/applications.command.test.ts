import { describe, expect, it, vi } from 'vitest';

import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import {
  ApplicationsService,
  ApplicationStatus,
  InvalidStatusTransitionError,
} from '../../../modules/applications/index.js';
import { StatusCommand } from './applications.command.js';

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
