import { describe, expect, it } from 'vitest';

import { ApplicationStatus } from '../../database/index.js';
import { ALLOWED_TRANSITIONS, canTransition } from './transitions.js';

const STATUSES = Object.values(ApplicationStatus);

/** Every allowed move, written out independently of `ALLOWED_TRANSITIONS`. */
const ALLOWED = new Set([
  'saved>applied',
  'saved>withdrawn',
  'applied>interviewing',
  'applied>rejected',
  'applied>withdrawn',
  'interviewing>offer',
  'interviewing>rejected',
  'interviewing>withdrawn',
  'offer>withdrawn',
]);

describe('canTransition', () => {
  it('covers the six statuses', () => {
    expect(STATUSES).toEqual([
      'saved',
      'applied',
      'interviewing',
      'offer',
      'rejected',
      'withdrawn',
    ]);
    expect(Object.keys(ALLOWED_TRANSITIONS).sort()).toEqual([...STATUSES].sort());
  });

  const pairs = STATUSES.flatMap((from) => STATUSES.map((to) => [from, to] as const));

  it('checks all 36 pairs', () => {
    expect(pairs).toHaveLength(36);
  });

  it.each(pairs)('%s → %s', (from, to) => {
    expect(canTransition(from, to)).toBe(ALLOWED.has(`${from}>${to}`));
  });

  it('has no exits from the final statuses', () => {
    expect(ALLOWED_TRANSITIONS.rejected).toEqual([]);
    expect(ALLOWED_TRANSITIONS.withdrawn).toEqual([]);
  });

  it('rejects unknown statuses', () => {
    expect(canTransition('unknown' as ApplicationStatus, ApplicationStatus.applied)).toBe(false);
    expect(canTransition('toString' as ApplicationStatus, ApplicationStatus.applied)).toBe(false);
    expect(canTransition(ApplicationStatus.saved, 'unknown' as ApplicationStatus)).toBe(false);
  });

  it('cannot be changed at runtime', () => {
    expect(Object.isFrozen(ALLOWED_TRANSITIONS)).toBe(true);
    expect(Object.isFrozen(ALLOWED_TRANSITIONS.saved)).toBe(true);
  });
});
