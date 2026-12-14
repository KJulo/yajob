import { ApplicationStatus } from '../../database/index.js';

/**
 * The status moves an application may make. Moves only go forward through the pipeline, and
 * `withdrawn` is reachable from every non-final status. `rejected` and `withdrawn` are final.
 * A move to the same status is not a transition.
 */
export const ALLOWED_TRANSITIONS: Readonly<
  Record<ApplicationStatus, readonly ApplicationStatus[]>
> = Object.freeze({
  [ApplicationStatus.saved]: Object.freeze([
    ApplicationStatus.applied,
    ApplicationStatus.withdrawn,
  ]),
  [ApplicationStatus.applied]: Object.freeze([
    ApplicationStatus.interviewing,
    ApplicationStatus.rejected,
    ApplicationStatus.withdrawn,
  ]),
  [ApplicationStatus.interviewing]: Object.freeze([
    ApplicationStatus.offer,
    ApplicationStatus.rejected,
    ApplicationStatus.withdrawn,
  ]),
  [ApplicationStatus.offer]: Object.freeze([ApplicationStatus.withdrawn]),
  [ApplicationStatus.rejected]: Object.freeze([]),
  [ApplicationStatus.withdrawn]: Object.freeze([]),
});

/** Whether an application in status `from` may move to `to`. Unknown statuses are never allowed. */
export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  if (!Object.hasOwn(ALLOWED_TRANSITIONS, from)) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}
