import type { Type } from '@nestjs/common';

import { ApplicationsCommandModule } from './applications/applications.module.js';
import { ProfileCommandModule } from './profile/profile.module.js';
import { ExportCommandModule } from './export/export.module.js';
import { ListCommandModule } from './list/list.module.js';
import { ScrapeCommandModule } from './scrape/scrape.module.js';
import { SourcesCommandModule } from './sources/sources.module.js';
import { RemindersCommandModule } from './reminders/reminders.module.js';

/**
 * Every `yajob` command, one Nest module each. A command module provides its `@Command()` class
 * and imports the service modules it uses through their public API (`modules/<name>/index.ts`);
 * the shared core (config, logging, database, HTTP client) is already there. Adding a command is a
 * new folder here plus one entry in this list.
 */
export const CLI_COMMAND_MODULES: readonly Type[] = [
  ApplicationsCommandModule,
  ProfileCommandModule,
  ScrapeCommandModule,
  SourcesCommandModule,
  ListCommandModule,
  ExportCommandModule,
  RemindersCommandModule,
];
