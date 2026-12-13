import { type DynamicModule, Module, type Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { CommandRunner, CommandRunnerModule, CommandRunnerService } from 'nest-commander';
import { Logger } from 'nestjs-pino';

import { readApiVersion } from '../config/version.js';
import { CliError } from './cli-error.js';
import { type CliStreams, PROCESS_STREAMS } from './cli-output.js';
import { CLI_NAME, CliProgram } from './cli-program.js';
import { CliModule } from './cli.module.js';
import { CLI_COMMAND_MODULES } from './commands/index.js';

@Module({})
class CommandRootModule {}

// Help needs command metadata, not the services injected into command constructors.
function helpModule(commands: readonly Type[]): DynamicModule {
  const providers = commands.flatMap((module) => {
    const entries: unknown = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, module);
    if (!Array.isArray(entries)) return [];
    return (entries as unknown[])
      .filter(
        (entry): entry is Type<CommandRunner> =>
          typeof entry === 'function' &&
          (entry as unknown as { prototype: unknown }).prototype instanceof CommandRunner,
      )
      .map((entry) => ({
        provide: entry,
        useValue: Object.create(
          (entry as unknown as { prototype: CommandRunner }).prototype,
        ) as CommandRunner,
      }));
  });
  return { module: CommandRootModule, providers: [...providers, CliProgram] };
}

function isHelpRequest(args: readonly string[]): boolean {
  return (
    args[0] === 'help' ||
    args[0] === '--help' ||
    args[0] === '-h' ||
    args[1] === '--help' ||
    args[1] === '-h' ||
    args[0] === '--version' ||
    args[0] === '-V'
  );
}

export interface RunCliOptions {
  /** Where commands, help and errors are printed. Defaults to the process's stdout and stderr. */
  readonly streams?: CliStreams;
  /** The command modules. Defaults to `CLI_COMMAND_MODULES`; tests may pass their own. */
  readonly commands?: readonly Type[];
}

/**
 * Runs the `yajob` CLI with the given arguments (without `node` and the script path) and resolves
 * to the process exit code. It boots the CLI application, runs the command, and always closes the
 * application (database included). It never calls `process.exit()`, so tests run it in-process
 * with in-memory `streams`.
 */
export async function runCli(
  args: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const streams = options.streams ?? PROCESS_STREAMS;
  let failure: unknown;
  const isHelp = isHelpRequest(args);
  const root = isHelp
    ? helpModule(options.commands ?? CLI_COMMAND_MODULES)
    : CliModule.forRoot({ streams, ...(options.commands && { commands: options.commands }) });
  const module = CommandRunnerModule.forModule(root, {
    version: readApiVersion(),
    outputConfiguration: { writeOut: streams.out, writeErr: streams.err },
    helpConfiguration: { sortSubcommands: true },
    serviceErrorHandler: (error) => {
      failure = error;
    },
  });
  try {
    // NestFactory.create returns before lifecycle hooks run, so even a failed init can be closed.
    const app = await NestFactory.create(module, { logger: false, abortOnError: false });
    try {
      await app.init();
      if (!isHelp) app.useLogger(app.get(Logger));
      await app.get(CommandRunnerService).run(['node', CLI_NAME, ...args]);
    } catch (error) {
      failure ??= error;
    } finally {
      try {
        await app.close();
      } catch (error) {
        failure ??= error;
      }
    }
  } catch (error) {
    failure ??= error;
  }
  return failure === undefined ? 0 : reportFailure(failure, streams);
}

/** Prints a failure (unless commander already did) and returns its exit code. */
function reportFailure(error: unknown, streams: CliStreams): number {
  // commander has already printed its own errors (an unknown command, a missing argument) and the
  // help or version output, and tells which exit code to use.
  if (isCommanderExit(error)) return error.exitCode;
  if (error instanceof CliError) {
    streams.err(`${CLI_NAME}: ${error.message}\n`);
    return Number.isInteger(error.exitCode) && error.exitCode > 0 ? error.exitCode : 1;
  }
  const message = error instanceof Error ? error.message : String(error);
  streams.err(`${CLI_NAME}: ${message.replace(/\s*\n\s*/g, ' ')}\n`);
  return 1;
}

/** commander's `CommanderError`, matched by shape because commander is not a direct dependency. */
function isCommanderExit(error: unknown): error is Error & { exitCode: number; code: string } {
  return (
    error instanceof Error &&
    'exitCode' in error &&
    typeof error.exitCode === 'number' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('commander.')
  );
}
