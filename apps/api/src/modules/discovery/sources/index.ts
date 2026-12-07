import type { DynamicModule, Type } from '@nestjs/common';

import { GetOnBrdSourceModule } from './getonbrd/index.js';
import { LinkedInSourceModule } from './linkedin/index.js';

/**
 * The job source modules bundled with YaJob, one per source (`sources/<source>/`). Adding a source
 * means adding its module here; nothing else in the core changes, because each module registers
 * its provider with `@RegisterJobProvider()` and the registry discovers it. See "Adding a new job
 * source" in CONTRIBUTING.md.
 */
export const JOB_SOURCE_MODULES: (Type | DynamicModule)[] = [
  GetOnBrdSourceModule,
  LinkedInSourceModule,
];
