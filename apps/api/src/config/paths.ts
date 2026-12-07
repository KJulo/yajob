import { join } from 'node:path';

/**
 * Root of the API package (`apps/api`), resolved from this file (`dist/config/paths.js` at
 * runtime) rather than from the working directory, so paths derived from it hold however the API
 * is launched (repo root, `apps/api`, Docker).
 */
export const API_ROOT = join(import.meta.dirname, '..', '..');

/** Optional `apps/api/.env` file. */
export const ENV_FILE_PATH = join(API_ROOT, '.env');
