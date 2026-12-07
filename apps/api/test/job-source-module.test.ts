import { Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type FullJob, jobSource, type JobSourceMetadata, type SearchQuery } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import {
  consumeSearch,
  type JobProvider,
  JobProviderRegistry,
  type JobSearch,
  RegisterJobProvider,
  SEARCH_COMPLETE,
  type SinglePhaseJobProvider,
} from '../src/modules/discovery/index.js';
import { fakeJob, FakeJobSourceModule, searchContext } from './fake-job-provider.js';

// Acceptance criterion of the provider contract: adding a job source is a new module and nothing
// else. This file writes a source from scratch, using only the discovery module's public API, and
// plugs it into the real application next to a fake source. No core file knows about it.

const SOURCE = jobSource('brand-new-board');

@RegisterJobProvider()
@Injectable()
class BrandNewBoardProvider implements SinglePhaseJobProvider {
  readonly metadata: JobSourceMetadata = {
    source: SOURCE,
    displayName: 'Brand New Board',
    url: 'https://brand-new-board.example',
    restriction: null,
    serverFilters: [],
    staleAfterHours: 24,
  };

  async *search(query: SearchQuery): JobSearch<FullJob> {
    for (const [index, keyword] of query.keywords.entries()) {
      await Promise.resolve(); // One request per keyword.
      yield fakeJob(SOURCE, { externalId: `job-${String(index)}`, title: `${keyword} developer` });
    }
    return SEARCH_COMPLETE;
  }
}

@Module({ providers: [BrandNewBoardProvider] })
class BrandNewBoardModule {}

const QUERY: SearchQuery = {
  keywords: ['react', 'vue'],
  location: null,
  workModes: [],
  postedWithinDays: null,
};

async function bootApp() {
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule,
      BrandNewBoardModule,
      FakeJobSourceModule.register({ source: 'fake-open' }),
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  return app;
}

describe('adding a job source', () => {
  it('only takes a new module: the registry finds it and runs can use it', async () => {
    const app = await bootApp();
    try {
      const registry = app.get(JobProviderRegistry);

      expect(registry.sources().map(({ metadata }) => metadata.source)).toEqual([
        'brand-new-board',
        'fake-open',
        'getonbrd',
      ]);
      const provider: JobProvider = registry.resolve('brand-new-board');
      expect(provider).toBeInstanceOf(BrandNewBoardProvider);

      const titles: string[] = [];
      const outcome = await consumeSearch(provider.search(QUERY, searchContext()), (job) => {
        titles.push(job.title);
      });

      expect(titles).toEqual(['react developer', 'vue developer']);
      expect(outcome).toEqual({ complete: true });
    } finally {
      await app.close();
    }
  });
});
