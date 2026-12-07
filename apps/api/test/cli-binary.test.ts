import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { API_ROOT } from '../src/config/paths.js';

// `pnpm yajob …` (from the repository root or from apps/api) and the package's `yajob` binary must
// all run the compiled CLI entry point, `dist/cli.js`, built from `src/cli.ts`. CI also runs
// `pnpm yajob --help` against the build.

const REPO_ROOT = join(API_ROOT, '..', '..');

const manifestSchema = z.object({
  bin: z.record(z.string(), z.string()).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

function readManifest(directory: string) {
  const json = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as unknown;
  return manifestSchema.parse(json);
}

describe('the yajob binary', () => {
  it('is the compiled src/cli.ts, which starts with a Node shebang', () => {
    const source = readFileSync(join(API_ROOT, 'src', 'cli.ts'), 'utf8');

    expect(source.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(readManifest(API_ROOT).bin).toEqual({ yajob: './dist/cli.js' });
  });

  it('runs through `pnpm yajob` from the repository root and from apps/api', () => {
    expect(readManifest(REPO_ROOT).scripts?.yajob).toBe('node apps/api/dist/cli.js');
    expect(readManifest(API_ROOT).scripts?.yajob).toBe('node dist/cli.js');
    expect(existsSync(join(REPO_ROOT, 'apps', 'api', 'src', 'cli.ts'))).toBe(true);
  });
});
