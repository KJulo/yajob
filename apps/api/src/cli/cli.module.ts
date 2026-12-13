import { type DynamicModule, Module, type Type } from '@nestjs/common';

import { CoreModule } from '../core.module.js';
import { CliOutput, type CliStreams } from './cli-output.js';
import { CliProgram } from './cli-program.js';
import { CLI_COMMAND_MODULES } from './commands/index.js';

/**
 * Root module of the `yajob` CLI: the same core as the API (see `CoreModule`), without the HTTP
 * transport, plus the commands. `CliOutput` is global so every command module can inject it.
 */
export interface CliModuleOptions {
  /** Where commands print. */
  readonly streams: CliStreams;
  /** The command modules; `CLI_COMMAND_MODULES` unless a test passes its own. */
  readonly commands?: readonly Type[];
}

@Module({})
export class CliModule {
  static forRoot({ streams, commands = CLI_COMMAND_MODULES }: CliModuleOptions): DynamicModule {
    return {
      module: CliModule,
      global: true,
      imports: [
        CoreModule.forRoot({
          // Logs go to stderr and only from `warn` up unless LOG_LEVEL says otherwise, so a
          // command's output is not buried under startup lines.
          logDestination: 'stderr',
          envDefaults: { LOG_LEVEL: 'warn' },
        }),
        ...commands,
      ],
      providers: [{ provide: CliOutput, useValue: new CliOutput(streams) }, CliProgram],
      exports: [CliOutput],
    };
  }
}
