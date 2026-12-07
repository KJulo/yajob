import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { API_ROOT } from './paths.js';

/** The API's version, from `apps/api/package.json`. */
export function readApiVersion(): string {
  const manifest = JSON.parse(readFileSync(join(API_ROOT, 'package.json'), 'utf8')) as unknown;
  return z.object({ version: z.string().min(1) }).parse(manifest).version;
}
