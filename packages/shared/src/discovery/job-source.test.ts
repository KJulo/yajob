import { describe, expect, expectTypeOf, it } from 'vitest';

import { isJobSource, type JobSource, jobSource } from './job-source.js';

describe('job source ids', () => {
  it.each(['getonbrd', 'linkedin', 'indeed', 'computrabajo-cl', 'a1'])('accepts %s', (value) => {
    expect(isJobSource(value)).toBe(true);
    expect(jobSource(value)).toBe(value);
  });

  it.each(['', 'GetOnBrd', '1source', '-source', 'get on board', 'a'.repeat(33)])(
    'rejects %j',
    (value) => {
      expect(isJobSource(value)).toBe(false);
      expect(() => jobSource(value)).toThrow(TypeError);
    },
  );

  it('is a branded string, so a plain string is not a source', () => {
    expectTypeOf<JobSource>().toExtend<string>();
    expectTypeOf<string>().not.toExtend<JobSource>();
    expectTypeOf<'getonbrd'>().not.toExtend<JobSource>();
  });
});
