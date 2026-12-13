import { readApiVersion } from '../config/version.js';

export const PROJECT_URL = 'https://github.com/KJulo/yajob';

/**
 * The honest, stable `User-Agent` YaJob sends to job sources, as required by the provider rules in
 * CONTRIBUTING.md: `YaJob/<version> (+https://github.com/KJulo/yajob)`.
 */
export function defaultUserAgent(version = readApiVersion()): string {
  return `YaJob/${version} (+${PROJECT_URL})`;
}
