import { Injectable, Logger as NestLogger, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Command, CommandRunner, Option } from 'nest-commander';
import { Logger as PinoLogger } from 'nestjs-pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CliError } from '../src/cli/cli-error.js';
import { CliOutput, type CliStreams } from '../src/cli/cli-output.js';
import { CLI_COMMAND_MODULES } from '../src/cli/commands/index.js';
import { runCli, type RunCliOptions } from '../src/cli/run-cli.js';
import * as version from '../src/config/version.js';
import { DatabaseBusyError, Prisma } from '../src/database/index.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { DiscoveryModule, JobProviderRegistry } from '../src/modules/discovery/index.js';

// Runs the `yajob` CLI in-process, as `pnpm yajob …` does (src/cli.ts only forwards process.argv
// and sets the exit code), with every real module and an empty in-memory database
// (test/setup.ts).

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function yajob(
  args: readonly string[],
  commands?: RunCliOptions['commands'],
): Promise<CliResult> {
  let stdout = '';
  let stderr = '';
  const streams: CliStreams = {
    out: (text) => {
      stdout += text;
    },
    err: (text) => {
      stderr += text;
    },
  };
  const exitCode = await runCli(args, { streams, ...(commands && { commands }) });
  return { exitCode, stdout, stderr };
}

afterEach(() => {
  delete process.env.ENABLED_JOB_SOURCES;
  delete process.env.PORT;
  process.env.LOG_LEVEL = 'silent';
  vi.restoreAllMocks();
});

describe('yajob --help', () => {
  it('lists the commands', async () => {
    const { exitCode, stdout, stderr } = await yajob(['--help']);

    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toMatch(/^Usage: yajob \[options\] \[command\]/);
    expect(stdout).toContain('Commands:');
    expect(stdout).toMatch(/^ {2}sources\s+List the job sources/m);
    expect(stdout).toMatch(/^ {2}help \[command\]\s+display help for command/m);
    expect(stdout).toContain('Run "yajob help <command>"');
  });

  it.each([
    ['--help'],
    ['help', 'sources'],
    ['sources', '--help'],
    ['list', '--help'],
    ['export', '--help'],
    ['--version'],
  ])(
    'serves %s without validating configuration or connecting to the database',
    async (...args) => {
      process.env.PORT = 'abc';
      process.env.ENABLED_JOB_SOURCES = 'not-a-board';
      const connect = vi.spyOn(PrismaService.prototype, 'onModuleInit');
      const result = await yajob(args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toBe('');
      expect(result.stderr).toBe('');
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it('lists every registered command module', async () => {
    const { stdout } = await yajob(['--help']);
    const commandNames = [...stdout.matchAll(/^ {2}([a-z][\w-]*)\b/gm)].map((match) => match[1]);

    const seen = new Set<unknown>();
    const names = new Set<string>(['help']);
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
        typeof value === 'object' && 'module' in value
          ? (value as { module: unknown; providers?: unknown[]; imports?: unknown[] })
          : undefined;
      const module = dynamic?.module ?? value;
      if (typeof module !== 'function') return;
      const providers: unknown = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, module);
      const imports: unknown = Reflect.getMetadata(MODULE_METADATA.IMPORTS, module);
      for (const provider of [
        ...(Array.isArray(providers) ? (providers as unknown[]) : []),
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
          const metadata = Reflect.getMetadata('CommandBuilder:Command:Meta', candidate) as
            { name?: string } | undefined;
          if (metadata?.name) names.add(metadata.name);
        }
      }
      for (const imported of [
        ...(Array.isArray(imports) ? (imports as unknown[]) : []),
        ...(dynamic?.imports ?? []),
      ])
        visit(imported);
    }
    CLI_COMMAND_MODULES.forEach(visit);
    expect(commandNames).toEqual([...names].sort());

    expect(commandNames).toEqual([
      'applications',
      'apply',
      'export',
      'help',
      'list',
      'note',
      'profile',
      'remind',
      'reminders',
      'scrape',
      'sources',
      'status',
    ]);
  });

  it('shows the help of one command', async () => {
    const { exitCode, stdout } = await yajob(['help', 'sources']);

    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/^Usage: yajob sources \[options\]/);
    expect(stdout).toContain('List the job sources');
  });
});

describe('yajob', () => {
  it('prints the version from apps/api/package.json', async () => {
    const { exitCode, stdout } = await yajob(['--version']);

    expect(exitCode).toBe(0);
    expect(stdout).toBe(`${version.readApiVersion()}\n`);
  });

  it('reports errors while reading the version without rejecting', async () => {
    vi.spyOn(version, 'readApiVersion').mockImplementation(() => {
      throw new Error('invalid manifest');
    });
    const result = await yajob(['--help']);
    expect(result).toEqual({ exitCode: 1, stdout: '', stderr: 'yajob: invalid manifest\n' });
  });

  it.each([
    new DatabaseBusyError(new Error('busy\n  original')),
    new DatabaseBusyError('busy\n  original'),
    new Prisma.PrismaClientKnownRequestError(
      'Unable to start a transaction in the given time\n  original',
      { code: 'P2028', clientVersion: '7.10.1' },
    ),
  ])('explains a busy database: %o', async (failure) => {
    vi.spyOn(version, 'readApiVersion').mockImplementation(() => {
      throw failure;
    });
    const message =
      failure instanceof Prisma.PrismaClientKnownRequestError
        ? 'Unable to start a transaction in the given time original'
        : 'busy original';
    expect(await yajob(['--help'])).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: `yajob: The database is busy (a scrape may be writing). Try again in a moment. (${message})\n`,
    });
  });

  it('reports a closed transaction as a generic error', async () => {
    vi.spyOn(version, 'readApiVersion').mockImplementation(() => {
      throw new Prisma.PrismaClientKnownRequestError('Transaction already closed: expired', {
        code: 'P2028',
        clientVersion: '7.10.1',
      });
    });
    expect(await yajob(['--help'])).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'yajob: Transaction already closed: expired\n',
    });
  });

  it('uses the writing process hint for scrape', async () => {
    @Command({ name: 'scrape' })
    class FailingScrape extends CommandRunner {
      run(): Promise<void> {
        return Promise.reject(new DatabaseBusyError(new Error('locked')));
      }
    }
    @Module({ providers: [FailingScrape] })
    class FailingScrapeModule {}
    expect(await yajob(['scrape'], [FailingScrapeModule])).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'yajob: The database is busy (another process is writing). Try again in a moment. (locked)\n',
    });
  });

  it('restores the caller’s Nest logger after running', async () => {
    const previous = { log: vi.fn(), error: vi.fn(), warn: vi.fn() };
    NestLogger.overrideLogger(previous);
    await yajob(['--help']);
    NestLogger.warn('after CLI');
    expect(previous.warn).toHaveBeenCalledWith('after CLI');
  });

  it('prints the help on stderr and fails without a command', async () => {
    const { exitCode, stdout, stderr } = await yajob([]);

    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('Usage: yajob');
  });

  it('rejects an unknown command', async () => {
    const { exitCode, stdout, stderr } = await yajob(['scrap']);

    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain("unknown command 'scrap'");
  });

  it('rejects an unknown option of a command without exiting the process', async () => {
    const { exitCode, stderr } = await yajob(['sources', '--nope']);

    expect(exitCode).toBe(1);
    expect(stderr).toContain("unknown option '--nope'");
  });

  it('prints an environment validation failure once, without Nest startup errors', async () => {
    process.env.PORT = 'abc';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { exitCode, stderr } = await yajob(['sources']);
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/^yajob: Invalid environment configuration: .*PORT\n$/);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('disconnects the database when a lifecycle hook fails', async () => {
    process.env.ENABLED_JOB_SOURCES = 'not-a-board';
    const disconnect = vi.spyOn(PrismaService.prototype, 'onModuleDestroy');
    const { exitCode } = await yajob(['sources']);
    expect(exitCode).toBe(1);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('reports an invalid configuration as one line and fails', async () => {
    process.env.ENABLED_JOB_SOURCES = 'not-a-board';

    const { exitCode, stdout, stderr } = await yajob(['sources']);

    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toMatch(/^yajob: ENABLED_JOB_SOURCES names unknown job sources: not-a-board\./);
  });
});

describe('yajob sources', () => {
  it('lists the registered sources with their status', async () => {
    const { exitCode, stdout, stderr } = await yajob(['sources']);

    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const lines = stdout.split('\n');
    expect(lines[0]).toMatch(/^SOURCE\s+NAME\s+STATUS\s+URL\s+NOTES$/);
    expect(stdout).toMatch(/^getonbrd\s+Get on Board\s+enabled\s+https:\/\/\S+$/m);
    // Restricted sources are disabled by default and the notice says why.
    expect(stdout).toMatch(/^linkedin\s+LinkedIn\s+disabled\s+\S+\s+opt-in restricted$/m);
    expect(stdout).toContain('stays disabled unless ENABLED_JOB_SOURCES names it');
    expect(stdout).toContain("LinkedIn's User Agreement");
  });

  it('follows ENABLED_JOB_SOURCES', async () => {
    process.env.ENABLED_JOB_SOURCES = 'linkedin';
    process.env.LOG_LEVEL = 'warn';
    const warn = vi.spyOn(PinoLogger.prototype, 'warn');

    const { exitCode, stdout } = await yajob(['sources']);

    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/^getonbrd\s+Get on Board\s+disabled/m);
    expect(stdout).toMatch(/^linkedin\s+LinkedIn\s+enabled/m);
    expect(stdout).toContain('ENABLED_JOB_SOURCES enables it');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Opt-in restricted job source "linkedin" is enabled.'),
      'JobProviderRegistry',
    );
  });
});

// A new command is one module in CLI_COMMAND_MODULES: it gets the shared core and the service
// modules, and its failures become exit codes.
@Command({ name: 'probe', description: 'Test command' })
@Injectable()
class ProbeCommand extends CommandRunner {
  constructor(
    private readonly registry: JobProviderRegistry,
    private readonly output: CliOutput,
  ) {
    super();
  }

  run(_args: string[], options?: { fail?: string }): Promise<void> {
    if (options?.fail === 'zero') throw new CliError('invalid exit code', 0);
    if (options?.fail === 'expected') throw new CliError('nothing to do', 3);
    if (options?.fail === 'unexpected') throw new Error('boom');
    this.output.line(`sources: ${this.registry.sources().length.toString()}`);
    return Promise.resolve();
  }

  @Option({ flags: '--fail <kind>', description: 'Fail on purpose' })
  parseFail(value: string): string {
    return value;
  }
}

@Module({ imports: [DiscoveryModule], providers: [ProbeCommand] })
class ProbeCommandModule {}

@Module({ imports: [ProbeCommandModule] })
class NestedProbeModule {}

@Module({})
class DynamicProbeModule {
  static register() {
    return { module: DynamicProbeModule, providers: [ProbeCommand] };
  }
}

@Module({ imports: [DynamicProbeModule.register()] })
class DynamicParentModule {}

@Command({ name: 'custom', description: 'Custom short option' })
class CustomCommand extends CommandRunner {
  constructor(private readonly output: CliOutput) {
    super();
  }
  run(_args: string[], options: { hello?: boolean }): Promise<void> {
    this.output.line(`hello: ${String(options.hello)}`);
    return Promise.resolve();
  }
  @Option({ flags: '-h, --hello', description: 'A custom option' })
  parseHello(): boolean {
    return true;
  }
}

@Module({ providers: [CustomCommand] })
class CustomModule {}

describe('a command module', () => {
  const commands = [...CLI_COMMAND_MODULES, ProbeCommandModule];

  it.each([NestedProbeModule, DynamicParentModule])(
    'includes commands from imported modules in help',
    async (module) => {
      const { stdout } = await yajob(['--help'], [module]);
      expect(stdout).toContain('probe');
    },
  );

  it('handles help after command options without connecting', async () => {
    process.env.PORT = 'abc';
    const { exitCode, stdout } = await yajob(['probe', '--fail', 'expected', '--help'], commands);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Test command');
  });

  it('runs a custom -h option with real dependencies', async () => {
    const { exitCode, stdout, stderr } = await yajob(['custom', '-h'], [CustomModule]);
    expect(exitCode).toBe(0);
    expect(stdout).toBe('hello: true\n');
    expect(stderr).toBe('');
  });

  it('treats help after -- as a command argument', async () => {
    const { exitCode, stdout } = await yajob(['probe', '--', '--help'], commands);
    expect(exitCode).toBe(0);
    expect(stdout).toBe('sources: 2\n');
  });

  it('injects the service modules and prints through CliOutput', async () => {
    const { exitCode, stdout } = await yajob(['probe'], commands);

    expect(exitCode).toBe(0);
    expect(stdout).toBe('sources: 2\n');
  });

  it('turns a CliError into its message and exit code', async () => {
    const { exitCode, stdout, stderr } = await yajob(['probe', '--fail', 'expected'], commands);

    expect(exitCode).toBe(3);
    expect(stdout).toBe('');
    expect(stderr).toBe('yajob: nothing to do\n');
  });

  it('rejects a zero exit code for a CliError', async () => {
    const { exitCode, stderr } = await yajob(['probe', '--fail', 'zero'], commands);
    expect(exitCode).toBe(1);
    expect(stderr).toBe('yajob: invalid exit code\n');
  });

  it('turns any other error into exit code 1', async () => {
    const { exitCode, stderr } = await yajob(['probe', '--fail', 'unexpected'], commands);

    expect(exitCode).toBe(1);
    expect(stderr).toBe('yajob: boom\n');
  });
});
