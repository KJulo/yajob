import { ORPCError } from '@orpc/nest';
import { DatabaseBusyError } from '../database/index.js';
import {
  SearchProfileNotFoundError,
  InvalidJobOfferQueryError,
  SearchProfileValidationError,
  AmbiguousSearchProfileError,
  SearchProfileNameTakenError,
  UnknownJobSourceError,
  JobSourceDisabledError,
  InvalidScrapeOverridesError,
  InvalidSearchProfileError,
  ScrapeRunLateStartError,
  JobProviderError,
} from '../modules/discovery/index.js';
import {
  ApplicationNotFoundError,
  JobOfferNotFoundError,
  DuplicateApplicationError,
  ApplicationJobOfferConflictError,
  InvalidApplicationInputError,
  InvalidStatusTransitionError,
  FollowUpOnFinalApplicationError,
} from '../modules/applications/index.js';
export function mapRestError(error: unknown, setRetryAfter: () => void): never {
  if (error instanceof DatabaseBusyError) {
    setRetryAfter();
    throw new ORPCError('SERVICE_UNAVAILABLE');
  }
  if (error instanceof SearchProfileNotFoundError)
    throw new ORPCError('NOT_FOUND', { data: { resource: 'profile' } });
  if (error instanceof UnknownJobSourceError)
    throw new ORPCError('NOT_FOUND', { data: { resource: 'source' } });
  if (
    error instanceof SearchProfileNameTakenError ||
    error instanceof AmbiguousSearchProfileError ||
    error instanceof JobSourceDisabledError ||
    error instanceof ScrapeRunLateStartError
  )
    throw new ORPCError('CONFLICT');
  if (
    error instanceof SearchProfileValidationError ||
    error instanceof InvalidScrapeOverridesError ||
    error instanceof InvalidSearchProfileError
  )
    throw new ORPCError('BAD_REQUEST', { message: error.message });
  if (error instanceof JobProviderError) throw new ORPCError('BAD_GATEWAY');
  if (error instanceof ApplicationNotFoundError)
    throw new ORPCError('NOT_FOUND', { data: { resource: 'application' } });
  if (error instanceof JobOfferNotFoundError)
    throw new ORPCError('NOT_FOUND', { data: { resource: 'job' } });
  if (error instanceof DuplicateApplicationError)
    throw new ORPCError('CONFLICT', {
      data: {
        reason: error.reason,
        applicationId: error.applicationId,
        ...(error.jobOfferId && { jobOfferId: error.jobOfferId }),
      },
    });
  if (error instanceof InvalidStatusTransitionError) throw new ORPCError('UNPROCESSABLE_CONTENT');
  if (
    error instanceof ApplicationJobOfferConflictError ||
    error instanceof FollowUpOnFinalApplicationError
  )
    throw new ORPCError('CONFLICT');
  if (error instanceof InvalidApplicationInputError)
    throw new ORPCError('BAD_REQUEST', { message: error.message, data: { field: error.field } });
  if (error instanceof InvalidJobOfferQueryError) {
    if (error.field !== undefined)
      throw new ORPCError('BAD_REQUEST', { message: error.message, data: { field: error.field } });
    throw new ORPCError('BAD_REQUEST', { message: error.message });
  }
  throw error;
}
