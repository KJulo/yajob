import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type CommandRunner, InjectCommander } from 'nest-commander';

/** commander's `Command`, taken from nest-commander's types so commander needs no direct dependency. */
type CommanderCommand = Parameters<CommandRunner['setCommand']>[0];

export const CLI_NAME = 'yajob';

const DESCRIPTION =
  'YaJob from the terminal: discover job offers and manage your local instance. Commands run the ' +
  'same services as the API, in-process, against the database in DATABASE_URL.';

const HELP_FOOTER = `
Run "${CLI_NAME} help <command>" for a command's options.
Configuration comes from environment variables and apps/api/.env (see apps/api/README.md).
Logs go to stderr (LOG_LEVEL, "warn" by default), so stdout can be piped.`;

/**
 * Configures the root `yajob` command once nest-commander has added every `@Command()`: its name,
 * description and help, and how it exits. nest-commander builds the program in its own
 * `onModuleInit`, so this runs in `onApplicationBootstrap`, after all of them.
 */
@Injectable()
export class CliProgram implements OnApplicationBootstrap {
  constructor(@InjectCommander() private readonly program: CommanderCommand) {}

  onApplicationBootstrap(): void {
    this.program.name(CLI_NAME).description(DESCRIPTION).addHelpText('after', HELP_FOOTER);
    // commander calls `process.exit()` after `--help`, `--version` or a usage error. Throw instead,
    // on every command (subcommands do not inherit it), so `runCli` closes the app and returns the
    // exit code itself.
    forEachCommand(this.program, (command) =>
      command.exitOverride((error) => {
        throw error;
      }),
    );
  }
}

function forEachCommand(command: CommanderCommand, visit: (command: CommanderCommand) => void) {
  visit(command);
  for (const subcommand of command.commands) {
    forEachCommand(subcommand, visit);
  }
}
