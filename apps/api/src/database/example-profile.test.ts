import { compileKeywordMatcher } from '@yajob/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../test/database.js';
import { EXAMPLE_SEARCH_PROFILE, seedExampleSearchProfile } from './example-profile.js';

describe('seedExampleSearchProfile', () => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await createTestDatabase();
  });

  afterEach(async () => {
    await database.cleanup();
  });

  it('creates the example profile in an empty database', async () => {
    const result = await seedExampleSearchProfile(database.prisma);

    expect(result).toMatchObject({ name: 'Fullstack / Frontend', created: true });
    const stored = await database.prisma.searchProfile.findUniqueOrThrow({
      where: { id: result.id },
    });
    expect(stored).toMatchObject(EXAMPLE_SEARCH_PROFILE);
  });

  it('leaves an edited example profile untouched when it runs again', async () => {
    const { id } = await seedExampleSearchProfile(database.prisma);
    const edits = { location: 'Chile', excludeKeywords: ['Senior'], workModes: ['remote'] };
    await database.prisma.searchProfile.update({ where: { id }, data: edits });

    const rerun = await seedExampleSearchProfile(database.prisma);

    expect(rerun).toEqual({ id, name: 'Fullstack / Frontend', created: false });
    expect(await database.prisma.searchProfile.count()).toBe(1);
    expect(await database.prisma.searchProfile.findUniqueOrThrow({ where: { id } })).toMatchObject(
      edits,
    );
  });
});

describe('example search profile matching', () => {
  it('matches English and Spanish titles', () => {
    const match = compileKeywordMatcher(EXAMPLE_SEARCH_PROFILE);
    for (const title of [
      'Front-End Developer',
      'Desarrollador Frontend',
      'Desarrolladora Fullstack',
    ]) {
      expect(match({ title, tags: [], description: null }).matches).toBe(true);
    }
  });
});
