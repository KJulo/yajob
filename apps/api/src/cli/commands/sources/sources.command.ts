import { Command, CommandRunner } from 'nest-commander';

import { JobProviderRegistry } from '../../../modules/discovery/index.js';
import { CliOutput } from '../../cli-output.js';
import { formatTable, sanitizeTerminalUrl } from '../../format-table.js';

/** `yajob sources`: the job sources this instance knows and whether runs use them. */
@Command({
  name: 'sources',
  description: 'List the job sources and whether they are enabled (ENABLED_JOB_SOURCES)',
})
export class SourcesCommand extends CommandRunner {
  constructor(
    private readonly registry: JobProviderRegistry,
    private readonly output: CliOutput,
  ) {
    super();
  }

  run(): Promise<void> {
    const sources = this.registry.sources();
    if (sources.length === 0) {
      this.output.line('No job sources are registered.');
      return Promise.resolve();
    }

    const rows = sources.map(({ metadata, enabled }) => [
      metadata.source,
      metadata.displayName,
      enabled ? 'enabled' : 'disabled',
      sanitizeTerminalUrl(metadata.url),
      metadata.restriction === null ? '' : 'opt-in restricted',
    ]);
    for (const line of formatTable([['SOURCE', 'NAME', 'STATUS', 'URL', 'NOTES'], ...rows])) {
      this.output.line(line);
    }

    for (const { metadata, enabled } of sources) {
      if (metadata.restriction === null) continue;
      this.output.line();
      this.output.line(
        enabled
          ? `${metadata.source} is an opt-in restricted source and ENABLED_JOB_SOURCES enables it.`
          : `${metadata.source} is an opt-in restricted source: it stays disabled unless ENABLED_JOB_SOURCES names it.`,
      );
      this.output.line(metadata.restriction.notice);
    }
    return Promise.resolve();
  }
}
