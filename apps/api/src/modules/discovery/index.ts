// Public API of the discovery module. Other code imports this file, never the module's internals.
export { DiscoveryModule } from './discovery.module.js';
// Deduplication: fingerprinting and job offer persistence.
export {
  computeJobFingerprint,
  FINGERPRINT_VERSION,
  type JobFingerprintInput,
} from './deduplication/fingerprint.js';
export {
  JobOfferStore,
  type StoredJobOffer,
  type UpsertJobOfferResult,
} from './deduplication/job-offer.store.js';
export {
  type JobLocationFingerprintInput,
  normalizeCompanyName,
  normalizeJobLocation,
  normalizeJobTitle,
} from './deduplication/normalize.js';
// The job provider contract: implemented by source modules, used by the CLI and the orchestrator.
export { consumeSearch } from './providers/consume-search.js';
export {
  isTwoPhaseProvider,
  type JobDetailResult,
  type JobProvider,
  type JobSearch,
  SEARCH_COMPLETE,
  type SearchContext,
  type SearchOutcome,
  type SearchStopReason,
  searchStopped,
  type SinglePhaseJobProvider,
  type TwoPhaseJobProvider,
} from './providers/job-provider.js';
export {
  JobProviderError,
  type JobProviderErrorKind,
  JobSourceDisabledError,
  UnknownJobSourceError,
} from './providers/job-provider.errors.js';
export { JobProviderRegistry, type JobSourceStatus } from './providers/job-provider.registry.js';
export { mergeJobDetail } from './providers/merge-job-detail.js';
export { RegisterJobProvider } from './providers/register-job-provider.js';
