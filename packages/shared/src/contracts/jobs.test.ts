import { describe, expect, it } from 'vitest';
import { contract, JobsListInputSchema } from './index.js';

describe('jobs contract', () => {
  it('declares the REST paths', () => {
    expect(contract.jobs.list['~orpc'].route).toMatchObject({ method: 'GET', path: '/jobs' });
    expect(contract.jobs.get['~orpc'].route).toMatchObject({ method: 'GET', path: '/jobs/{id}' });
  });
  it('parses query parameters and defaults', () => {
    expect(
      JobsListInputSchema.parse({ source: 'test', new: 'false', workMode: ['onsite', 'remote'] }),
    ).toMatchObject({ source: ['test'], new: false, workMode: ['onsite', 'remote'], limit: 50 });
  });
  it.each([
    { limit: 0 },
    { limit: 201 },
    { limit: '1.5' },
    { since: 'yesterday' },
    { workMode: 'office' },
    { new: 'yes' },
  ])('rejects %j', (input) => {
    expect(JobsListInputSchema.safeParse(input).success).toBe(false);
  });
});
