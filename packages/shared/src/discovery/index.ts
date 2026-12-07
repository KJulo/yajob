// Job Discovery contracts shared by the API and its clients: source ids, the normalized job shape,
// search queries and source metadata. The provider interface itself lives in the API's discovery
// module, since only the backend runs providers.
export * from './job-source.js';
export * from './job-source-metadata.js';
export * from './normalized-job.js';
export * from './search-query.js';
