import { type INestApplicationContext, Logger as NestLogger, type Type } from '@nestjs/common';
import { CommandFactory, CommandRunnerService } from 'nest-commander';
import { Logger } from 'nestjs-pino';

import { readApiVersion } from '../config/version.js';
import { CliError } from './cli-error.js';
import { type CliStreams, PROCESS_STREAMS } from './cli-output.js';
import { CLI_NAME } from './cli-program.js';
import { CliModule } from './cli.module.js';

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
  let app: INestApplicationContext;
  try {
    app = await CommandFactory.createWithoutRunning(
      CliModule.forRoot({ streams, ...(options.commands && { commands: options.commands }) }),
      {
        // Nest's own startup lines are buffered and replayed through pino below, which drops them
        // under the CLI's default `warn` level.
        bufferLogs: true,
        // Nest aborts the process on a startup error by default; report it like any other failure.
        abortOnError: false,
        version: readApiVersion(),
        outputConfiguration: { writeOut: streams.out, writeErr: streams.err },
        helpConfiguration: { sortSubcommands: true },
        serviceErrorHandler: (error) => {
          failure = error;
        },
      },
    );
  } catch (error) {
    // Detach Nest's log buffer, which nothing will replay now (the error is reported below).
    NestLogger.flush();
    return reportFailure(error, streams);
  }

  try {
    app.useLogger(app.get(Logger));
    app.flushLogs();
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
  return failure === undefined ? 0 : reportFailure(failure, streams);
}

/** Prints a failure (unless commander already did) and returns its exit code. */
function reportFailure(error: unknown, streams: CliStreams): number {
  // commander has already printed its own errors (an unknown command, a missing argument) and the
  // help or version output, and tells which exit code to use.
  if (isCommanderExit(error)) return error.exitCode;
  if (error instanceof CliError) {
    streams.err(`${CLI_NAME}: ${error.message}\n`);
    return error.exitCode;
  }
  const message = error instanceof Error ? error.message : String(error);
  streams.err(`${CLI_NAME}: ${message}\n`);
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
