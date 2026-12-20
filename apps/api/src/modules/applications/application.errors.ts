import type { ApplicationStatus } from '../../database/index.js';

export class DuplicateApplicationError extends Error {
  override readonly name = 'DuplicateApplicationError';
  constructor(
    readonly reason: 'offer' | 'url',
    readonly applicationId: string,
    readonly jobOfferId?: string,
  ) {
    super(`Duplicate application ${applicationId} for ${reason}.`);
  }
}

/** No application has this id. */
export class ApplicationNotFoundError extends Error {
  override readonly name = 'ApplicationNotFoundError';

  constructor(readonly applicationId: string) {
    super(`No application with id "${applicationId}".`);
  }
}

/** No contact with this id belongs to the given application. */
export class ContactNotFoundError extends Error {
  override readonly name = 'ContactNotFoundError';

  constructor(
    readonly applicationId: string,
    readonly contactId: string,
  ) {
    super(`No contact with id "${contactId}" on application "${applicationId}".`);
  }
}

/** The status move is not in `ALLOWED_TRANSITIONS`. */
export class InvalidStatusTransitionError extends Error {
  override readonly name = 'InvalidStatusTransitionError';

  constructor(
    readonly from: ApplicationStatus,
    readonly to: ApplicationStatus,
  ) {
    super(`An application cannot move from "${from}" to "${to}".`);
  }
}

/**
 * The job offer link is refused. `already-linked`: the application is already linked, to
 * `jobOfferId`, and `requestedJobOfferId` is the offer the caller asked for. `offer-taken`: the
 * offer `jobOfferId` belongs to another application.
 */
export class ApplicationJobOfferConflictError extends Error {
  override readonly name = 'ApplicationJobOfferConflictError';

  constructor(
    readonly reason: 'already-linked' | 'offer-taken',
    readonly jobOfferId: string,
    readonly applicationId?: string,
    readonly requestedJobOfferId?: string,
  ) {
    super(
      reason === 'already-linked'
        ? `Application "${applicationId ?? ''}" is already linked to job offer "${jobOfferId}".`
        : `Job offer "${jobOfferId}" is already linked to another application.`,
    );
  }
}

/** The `jobOfferId` given does not match a stored job offer (a foreign key violation). */
export class JobOfferNotFoundError extends Error {
  override readonly name: string = 'JobOfferNotFoundError';

  constructor(readonly jobOfferId: string) {
    super(`No job offer with id "${jobOfferId}".`);
  }
}

/** An input value is out of range: an empty required text, or an initial status not allowed. */
export class InvalidApplicationInputError extends RangeError {
  override readonly name = 'InvalidApplicationInputError';

  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

/** A final application cannot have a follow-up reminder. */
export class FollowUpOnFinalApplicationError extends Error {
  override readonly name = 'FollowUpOnFinalApplicationError';

  constructor(
    readonly applicationId: string,
    readonly status: ApplicationStatus,
  ) {
    super(`Application ${applicationId} is ${status}; final applications have no follow-up.`);
  }
}
