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
// Search profiles: the keywords and filters a scrape searches with.
export {
  AmbiguousSearchProfileError,
  overlappingKeywords,
  PROFILE_WORK_MODES,
  type SearchProfileInput,
  SearchProfileInputSchema,
  type SearchProfileListEntry,
  SearchProfileNameTakenError,
  SearchProfileService,
  SearchProfileValidationError,
} from './profiles/search-profile.service.js';
// Stored job offer queries for the CLI and API.
export {
  InvalidJobOfferQueryError,
  type JobOfferQueryFilter,
  type JobOfferQueryResult,
  type JobOfferSnapshot,
  JobOfferQueryService,
  type QueriedJobOffer,
} from './offers/job-offer-query.service.js';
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
// Scrape orchestrator: runs the providers for a search profile and records `ScrapeRun`s.
export {
  createJobFilter,
  type JobFilter,
  type JobFilterResult,
  type JobRejection,
} from './scrape/job-filter.js';
export {
  InvalidScrapeOverridesError,
  type ScrapeOptions,
  type ScrapeResult,
  ScrapeRunService,
  type SourceRunResult,
} from './scrape/scrape-run.service.js';
export { ScrapeRunLateStartError } from './scrape/scrape-run.store.js';
export {
  buildSearchQuery,
  InvalidSearchProfileError,
  type ParsedSearchProfile,
  parseSearchProfile,
  SearchProfileNotFoundError,
} from './scrape/search-profile.js';
export {
  escapeTerminalText,
  hasUnsafeTextChars,
  trimAsciiWhitespace,
  UNSAFE_TEXT_CHAR,
} from '../../text/unsafe-chars.js';
