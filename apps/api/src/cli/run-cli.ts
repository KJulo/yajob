import { type DynamicModule, Logger as NestLogger, Module, type Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { CommandRunner, CommandRunnerModule, CommandRunnerService } from 'nest-commander';
import { Logger } from 'nestjs-pino';

import { readApiVersion } from '../config/version.js';
import {
  DatabaseBusyError,
  isDatabaseContention,
  isPrismaOrDriverError,
} from '../database/index.js';
import { CliError } from './cli-error.js';
import { type CliStreams, PROCESS_STREAMS } from './cli-output.js';
import { CLI_NAME, CliProgram } from './cli-program.js';
import { CliModule } from './cli.module.js';
import { CLI_COMMAND_MODULES } from './commands/index.js';

@Module({})
class CommandRootModule {}

// Nest's factory changes the process-wide logger; preserve the caller's logger for in-process use.
class NestLoggerState extends NestLogger {
  static current() {
    return this.staticInstanceRef;
  }
}

// Help needs command metadata, not the services injected into command constructors.
function helpModule(commands: readonly Type[]): DynamicModule {
  const seen = new Set<unknown>();
  const runners = new Set<Type<CommandRunner>>();
  function visit(value: unknown): void {
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (
      typeof value === 'object' &&
      'forwardRef' in value &&
      typeof value.forwardRef === 'function'
    ) {
      visit((value.forwardRef as () => unknown)());
      return;
    }
    const dynamic =
      typeof value === 'object' && 'module' in value ? (value as DynamicModule) : undefined;
    const module = dynamic?.module ?? value;
    if (typeof module !== 'function') return;
    const entries: unknown = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, module);
    const imports: unknown = Reflect.getMetadata(MODULE_METADATA.IMPORTS, module);
    for (const provider of [
      ...(Array.isArray(entries) ? (entries as unknown[]) : []),
      ...(dynamic?.providers ?? []),
    ]) {
      const candidate =
        typeof provider === 'object' && provider !== null && 'useClass' in provider
          ? provider.useClass
          : provider;
      if (
        typeof candidate === 'function' &&
        (candidate as unknown as { prototype: unknown }).prototype instanceof CommandRunner
      ) {
        runners.add(candidate as Type<CommandRunner>);
      }
    }
    for (const imported of [
      ...(Array.isArray(imports) ? (imports as unknown[]) : []),
      ...(dynamic?.imports ?? []),
    ])
      visit(imported);
  }
  commands.forEach(visit);
  const providers = [...runners].map((entry) => {
    const instance = Object.create(
      (entry as unknown as { prototype: CommandRunner }).prototype,
    ) as CommandRunner;
    // A flag can be a command option or option value instead of a request for help.
    instance.run = () => {
      throw REAL_COMMAND_REQUIRED;
    };
    return { provide: entry, useValue: instance };
  });
  return { module: CommandRootModule, providers: [...providers, CliProgram] };
}

const REAL_COMMAND_REQUIRED = new Error('real command required');

function isHelpRequest(args: readonly string[]): boolean {
  const end = args.indexOf('--');
  const flags = end === -1 ? args : args.slice(0, end);
  return (
    args[0] === 'help' ||
    flags.includes('--help') ||
    flags.includes('-h') ||
    flags[0] === '--version' ||
    flags[0] === '-V'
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
  return runCliOnce(args, options, true);
}

async function runCliOnce(
  args: readonly string[],
  options: RunCliOptions,
  allowHelp: boolean,
): Promise<number> {
  const streams = options.streams ?? PROCESS_STREAMS;
  let failure: unknown;
  const previousLogger = NestLoggerState.current();
  try {
    const isHelp = allowHelp && isHelpRequest(args);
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
    // createApplicationContext initializes before returning, leaving no context to close if a
    // lifecycle hook throws. create returns before hooks but cannot close if creation itself fails.
    const app = await NestFactory.create(module, { logger: false, abortOnError: false });
    try {
      if (!isHelp) app.useLogger(app.get(Logger));
      await app.init();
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
  } finally {
    NestLogger.overrideLogger(previousLogger ?? false);
  }
  if (failure === REAL_COMMAND_REQUIRED) return runCliOnce(args, options, false);
  return failure === undefined ? 0 : reportFailure(failure, streams, args);
}

/** Prints a failure (unless commander already did) and returns its exit code. */
function reportFailure(error: unknown, streams: CliStreams, args: readonly string[]): number {
  // commander has already printed its own errors (an unknown command, a missing argument) and the
  // help or version output, and tells which exit code to use.
  if (isCommanderExit(error)) return error.exitCode;
  if (error instanceof CliError) {
    streams.err(`${CLI_NAME}: ${error.message}\n`);
    return Number.isInteger(error.exitCode) && error.exitCode > 0 ? error.exitCode : 1;
  }
  if (
    error instanceof DatabaseBusyError ||
    (isPrismaOrDriverError(error) && isDatabaseContention(error))
  ) {
    const original = error instanceof DatabaseBusyError ? error.cause : error;
    const message =
      original instanceof Error
        ? original.message
        : !(error instanceof DatabaseBusyError) &&
            typeof original === 'object' &&
            original !== null &&
            'message' in original &&
            typeof original.message === 'string'
          ? original.message
          : String(original);
    const hint =
      args.find((arg) => !arg.startsWith('-')) === 'scrape'
        ? 'another process is writing'
        : 'a scrape may be writing';
    streams.err(
      `${CLI_NAME}: The database is busy (${hint}). Try again in a moment. (${message.replace(/\s*\n\s*/g, ' ')})\n`,
    );
    return 1;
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
