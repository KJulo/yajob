// Public API of the applications module. Other code imports this file, never the module's internals.
export { ApplicationsModule } from './applications.module.js';
export {
  type AddContactInput,
  type ApplyInput,
  type LinkByUrlOffer,
  type LinkByUrlResult,
  type ApplyResult,
  type ApplicationListFilter,
  ApplicationsService,
  type ApplicationWithHistory,
  type CreateApplicationInput,
  type InitialApplicationStatus,
  type LinkJobOfferInput,
  type UpdateContactInput,
  replayStatus,
} from './applications.service.js';
export {
  DuplicateApplicationError,
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ContactNotFoundError,
  FollowUpOnFinalApplicationError,
  InvalidApplicationInputError,
  InvalidStatusTransitionError,
  JobOfferNotFoundError,
} from './application.errors.js';
export { ALLOWED_TRANSITIONS, canTransition } from './transitions.js';
export {
  type Application,
  type ApplicationEvent,
  ApplicationEventType,
  ApplicationStatus,
  type Contact,
} from '../../database/index.js';
