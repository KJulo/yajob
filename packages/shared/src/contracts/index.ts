import { jobsContract } from './jobs.js';
import { healthContract } from './health.js';
import { applicationsContract } from './applications.js';

/**
 * Base path of the versioned REST API. Contract paths are relative to it: the API serves
 * `contract.health.check` (`/health`) at `/api/v1/health`.
 */
export const API_BASE_PATH = '/api/v1';

/** The YaJob API contract. The API implements it and clients are typed from it. */
export const contract = {
  health: healthContract,
  jobs: jobsContract,
  applications: applicationsContract,
};

export type Contract = typeof contract;

export * from './health.js';

export * from './jobs.js';
export * from './applications.js';
