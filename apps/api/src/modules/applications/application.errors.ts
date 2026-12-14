import type { ApplicationStatus } from '../../database/index.js';

/** No application has this id. */
export class ApplicationNotFoundError extends Error {
  override readonly name = 'ApplicationNotFoundError';

  constructor(readonly applicationId: string) {
    super(`No application with id "${applicationId}".`);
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
 * The application's status changed between reading it and updating it (another process moved it).
 * Nothing was written; `current` is the status found on the re-read.
 */
export class ApplicationStatusConflictError extends Error {
  override readonly name = 'ApplicationStatusConflictError';

  constructor(
    readonly applicationId: string,
    readonly expected: ApplicationStatus,
    readonly current: ApplicationStatus,
  ) {
    super(
      `Application "${applicationId}" changed from "${expected}" to "${current}" in the meantime; nothing was written.`,
    );
  }
}

/**
 * The job offer link is refused: the application is already linked to an offer (`already-linked`),
 * or the offer belongs to another application (`offer-taken`).
 */
export class ApplicationJobOfferConflictError extends Error {
  override readonly name = 'ApplicationJobOfferConflictError';

  constructor(
    readonly reason: 'already-linked' | 'offer-taken',
    readonly jobOfferId: string,
    readonly applicationId?: string,
  ) {
    super(
      reason === 'already-linked'
        ? `Application "${applicationId ?? ''}" is already linked to a job offer.`
        : `Job offer "${jobOfferId}" is already linked to another application.`,
    );
  }
}

/** The `jobOfferId` given does not match a stored job offer (a foreign key violation). */
export class JobOfferNotFoundError extends Error {
  override readonly name = 'JobOfferNotFoundError';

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
