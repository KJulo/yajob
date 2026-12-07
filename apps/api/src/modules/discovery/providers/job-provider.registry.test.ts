import { type DynamicModule, Injectable, Module, Scope, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { jobSource, type JobSourceMetadata } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import {
  FakeJobProvider,
  FakeJobSourceModule,
  testConfigModule,
} from '../../../../test/fake-job-provider.js';
import { DiscoveryModule } from '../discovery.module.js';
import { GetOnBrdSourceModule } from '../sources/getonbrd/index.js';

@Module({})
class EmptySourceModule {}
import { SEARCH_COMPLETE } from './job-provider.js';
import { JobSourceDisabledError, UnknownJobSourceError } from './job-provider.errors.js';
import { JobProviderRegistry } from './job-provider.registry.js';
import { RegisterJobProvider } from './register-job-provider.js';

const NOTICE = 'Fake Restricted forbids automated access. It may block your IP.';

const OPEN_SOURCE = FakeJobSourceModule.register({ source: 'fake-open' });
const OTHER_SOURCE = FakeJobSourceModule.register({ source: 'fake-other' });
const RESTRICTED_SOURCE = FakeJobSourceModule.register({
  source: 'fake-restricted',
  restrictionNotice: NOTICE,
});

async function bootRegistry(
  sourceModules: (Type | DynamicModule)[],
  env: Record<string, string> = {},
): Promise<JobProviderRegistry> {
  const moduleRef = await Test.createTestingModule({
    imports: [testConfigModule(env), DiscoveryModule, ...sourceModules],
  })
    .overrideModule(GetOnBrdSourceModule)
    .useModule(EmptySourceModule)
    .compile();
  // Runs `onModuleInit`, where the registry collects the providers.
  await moduleRef.init();
  return moduleRef.get(JobProviderRegistry);
}

describe('JobProviderRegistry', () => {
  it('resolves each registered provider by its source id', async () => {
    const registry = await bootRegistry([OPEN_SOURCE, OTHER_SOURCE]);

    const open = registry.resolve('fake-open');
    const other = registry.resolve('fake-other');

    expect(open).toBeInstanceOf(FakeJobProvider);
    expect(open.metadata.source).toBe('fake-open');
    expect(other.metadata.source).toBe('fake-other');
    expect(open).not.toBe(other);
    expect(registry.enabledProviders()).toEqual([open, other]);
  });

  it('throws UnknownJobSourceError for a source nobody registered', async () => {
    const registry = await bootRegistry([OPEN_SOURCE]);

    expect(() => registry.resolve('indeed')).toThrow(UnknownJobSourceError);
    expect(() => registry.resolve('indeed')).toThrow(/Registered sources: fake-open/);
  });

  it('starts with no providers', async () => {
    const registry = await bootRegistry([]);

    expect(registry.sources()).toEqual([]);
    expect(registry.enabledProviders()).toEqual([]);
  });

  describe('opt-in restricted sources', () => {
    it('keeps them disabled by default and exposes their notice', async () => {
      const registry = await bootRegistry([OPEN_SOURCE, RESTRICTED_SOURCE]);

      expect(registry.sources()).toEqual([
        { metadata: expect.objectContaining({ source: 'fake-open' }) as unknown, enabled: true },
        {
          metadata: expect.objectContaining({
            source: 'fake-restricted',
            restriction: { notice: NOTICE },
          }) as unknown,
          enabled: false,
        },
      ]);
      expect(registry.enabledProviders().map((p) => p.metadata.source)).toEqual(['fake-open']);
      expect(() => registry.resolve('fake-restricted')).toThrow(JobSourceDisabledError);
      expect(() => registry.resolve('fake-restricted')).toThrow(/opt-in restricted source/);
      try {
        registry.resolve('fake-restricted');
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(JobSourceDisabledError);
        expect((error as JobSourceDisabledError).notice).toBe(NOTICE);
      }
    });

    it('enables one when ENABLED_JOB_SOURCES names it', async () => {
      const registry = await bootRegistry([OPEN_SOURCE, RESTRICTED_SOURCE], {
        ENABLED_JOB_SOURCES: 'fake-open,fake-restricted',
      });

      expect(registry.resolve('fake-restricted').metadata.restriction).toEqual({ notice: NOTICE });
      expect(registry.enabledProviders().map((p) => p.metadata.source)).toEqual([
        'fake-open',
        'fake-restricted',
      ]);
    });
  });

  it('enables exactly the sources ENABLED_JOB_SOURCES lists', async () => {
    const registry = await bootRegistry([OPEN_SOURCE, OTHER_SOURCE, RESTRICTED_SOURCE], {
      ENABLED_JOB_SOURCES: 'fake-other',
    });

    expect(registry.enabledProviders().map((p) => p.metadata.source)).toEqual(['fake-other']);
    expect(() => registry.resolve('fake-open')).toThrow(JobSourceDisabledError);
    expect(() => registry.resolve('fake-open')).not.toThrow(/restricted/);
    try {
      registry.resolve('fake-open');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(JobSourceDisabledError);
      expect((error as JobSourceDisabledError).notice).toBeNull();
    }
  });

  describe('refuses to start', () => {
    it('when ENABLED_JOB_SOURCES names an unknown source', async () => {
      await expect(
        bootRegistry([OPEN_SOURCE], { ENABLED_JOB_SOURCES: 'fake-open,fake-typo' }),
      ).rejects.toThrow(/ENABLED_JOB_SOURCES names unknown job sources: fake-typo/);
    });

    it('when two providers claim the same source', async () => {
      await expect(
        bootRegistry([
          OPEN_SOURCE,
          FakeJobSourceModule.register({ source: 'fake-open', jobs: [] }),
        ]),
      ).rejects.toThrow(/Two job providers are registered for the source "fake-open"/);
    });

    it('when a provider has invalid metadata', async () => {
      @RegisterJobProvider()
      @Injectable()
      class BrokenProvider {
        readonly metadata = { source: 'Broken Source', displayName: 'Broken' };
        search(): never {
          throw new Error('not called');
        }
      }
      @Module({ providers: [BrokenProvider] })
      class BrokenSourceModule {}

      await expect(bootRegistry([BrokenSourceModule])).rejects.toThrow(
        /Job provider BrokenProvider has invalid metadata/,
      );
    });

    it('when a provider is request-scoped', async () => {
      @RegisterJobProvider()
      @Injectable({ scope: Scope.REQUEST })
      class RequestScopedProvider {}
      @Module({ providers: [RequestScopedProvider] })
      class RequestScopedSourceModule {}

      await expect(bootRegistry([RequestScopedSourceModule])).rejects.toThrow(
        /must be a singleton class provider/,
      );
    });

    it('when a provider is transient-scoped (class-field metadata)', async () => {
      @RegisterJobProvider()
      @Injectable({ scope: Scope.TRANSIENT })
      class TransientFieldProvider {
        readonly metadata: JobSourceMetadata = {
          source: jobSource('fake-transient-field'),
          displayName: 'Fake Transient',
          url: 'https://fake-transient.example',
          restriction: null,
          serverFilters: [],
          staleAfterHours: null,
        };
        // eslint-disable-next-line require-yield -- A search with no results.
        async *search() {
          await Promise.resolve();
          return SEARCH_COMPLETE;
        }
      }
      @Module({ providers: [TransientFieldProvider] })
      class TransientFieldSourceModule {}

      await expect(bootRegistry([TransientFieldSourceModule])).rejects.toThrow(
        /must be a singleton class provider/,
      );
    });

    it('when a provider is transient-scoped (prototype getter metadata)', async () => {
      @RegisterJobProvider()
      @Injectable({ scope: Scope.TRANSIENT })
      class TransientGetterProvider {
        get metadata(): JobSourceMetadata {
          return {
            source: jobSource('fake-transient-getter'),
            displayName: 'Fake Transient Getter',
            url: 'https://fake-transient-getter.example',
            restriction: null,
            serverFilters: [],
            staleAfterHours: null,
          };
        }
        // eslint-disable-next-line require-yield -- A search with no results.
        async *search() {
          await Promise.resolve();
          return SEARCH_COMPLETE;
        }
      }
      @Module({ providers: [TransientGetterProvider] })
      class TransientGetterSourceModule {}

      await expect(bootRegistry([TransientGetterSourceModule])).rejects.toThrow(
        /must be a singleton class provider/,
      );
    });
  });
});
