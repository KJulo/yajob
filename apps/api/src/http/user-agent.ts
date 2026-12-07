import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { API_ROOT } from '../config/paths.js';

export const PROJECT_URL = 'https://github.com/KJulo/yajob';

/** The API's version, from `apps/api/package.json`. */
export function readApiVersion(): string {
  const manifest = JSON.parse(readFileSync(join(API_ROOT, 'package.json'), 'utf8')) as unknown;
  return z.object({ version: z.string().min(1) }).parse(manifest).version;
}

/**
 * The honest, stable `User-Agent` YaJob sends to job sources, as required by the provider rules in
 * CONTRIBUTING.md: `YaJob/<version> (+https://github.com/KJulo/yajob)`.
 */
export function defaultUserAgent(version = readApiVersion()): string {
  return `YaJob/${version} (+${PROJECT_URL})`;
}
