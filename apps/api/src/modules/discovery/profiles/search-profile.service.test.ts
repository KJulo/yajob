import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../../test/database.js';
import type { PrismaService } from '../../../database/index.js';
import { SearchProfileNotFoundError } from '../scrape/search-profile.js';
import {
  SearchProfileNameTakenError,
  SearchProfileService,
  SearchProfileValidationError,
} from './search-profile.service.js';

describe('SearchProfileService', () => {
  let db: TestDatabase;
  let profiles: SearchProfileService;

  beforeEach(async () => {
    db = await createTestDatabase();
    profiles = new SearchProfileService(db.prisma as unknown as PrismaService);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  describe('create', () => {
    it('stores a trimmed profile with de-duplicated keywords and work modes', async () => {
      const profile = await profiles.create({
        name: '  Frontend ',
        includeKeywords: [' Frontend Developer ', 'React', 'react', 'FRONTEND DEVELOPER'],
        excludeKeywords: ['Internship', 'internship'],
        location: '  Chile ',
        workModes: ['remote', 'hybrid', 'remote'],
      });

      const { id, ...fields } = profile;
      expect(typeof id).toBe('string');
      expect(fields).toEqual({
        name: 'Frontend',
        includeKeywords: ['Frontend Developer', 'React'],
        excludeKeywords: ['Internship'],
        location: 'Chile',
        workModes: ['remote', 'hybrid'],
      });
      const row = await db.prisma.searchProfile.findUniqueOrThrow({ where: { id: profile.id } });
      expect(row.includeKeywords).toEqual(['Frontend Developer', 'React']);
      expect(row.location).toBe('Chile');
    });

    it('accepts excludes that do not discard the searched terms', async () => {
      const profile = await profiles.create({
        name: 'Seeded',
        includeKeywords: ['Fullstack Developer', 'Desarrollador Frontend'],
        excludeKeywords: ['Internship', 'Práctica', 'Senior', 'Java'],
      });
      expect(profile.excludeKeywords).toEqual(['Internship', 'Práctica', 'Senior', 'Java']);
    });

    it('defaults to no excludes, any location and any work mode', async () => {
      const profile = await profiles.create({ name: 'Any', includeKeywords: ['Go'] });
      expect(profile).toMatchObject({ excludeKeywords: [], location: null, workModes: [] });
      expect(
        (await profiles.create({ name: 'Blank', includeKeywords: ['Go'], location: ' ' })).location,
      ).toBeNull();
    });

    it.each([
      [{ name: ' ', includeKeywords: ['Go'] }, /name cannot be empty/],
      [{ name: 'x'.repeat(81), includeKeywords: ['Go'] }, /longer than 80/],
      [{ name: 'No keywords', includeKeywords: [] }, /at least one include keyword/],
      [{ name: 'Blank keyword', includeKeywords: ['  '] }, /keyword cannot be empty/],
      [
        { name: 'Long keyword', includeKeywords: ['Go', 'y'.repeat(101)] },
        /Keyword "y{30}…" is longer than 100 characters/,
      ],
      [
        { name: 'Overlap', includeKeywords: ['React', 'Vue'], excludeKeywords: ['vue'] },
        /both searched for and excluded: vue/,
      ],
      [
        // An expanded variant of an include keyword (synonyms, EN/ES) counts as searched for.
        {
          name: 'Variant',
          includeKeywords: ['Frontend Developer'],
          excludeKeywords: ['Internship', 'Desarrollador Front-end'],
        },
        /both searched for and excluded: Desarrollador Front-end\./,
      ],
      [{ name: 'Punctuation', includeKeywords: ['-'] }, /Keyword "-" has no letters or digits/],
      [
        {
          name: 'Sub-phrase',
          includeKeywords: ['React Developer'],
          excludeKeywords: ['Developer'],
        },
        /both searched for and excluded: Developer\./,
      ],
      [
        // "Engineer" folds to "developer", which every "React Developer" title contains.
        { name: 'Synonym', includeKeywords: ['React Developer'], excludeKeywords: ['Engineer'] },
        /both searched for and excluded: Engineer\./,
      ],
      [{ name: 'Bad mode', includeKeywords: ['Go'], workModes: ['beach' as 'remote'] }, /./],
    ])('rejects invalid input %#', async (input, message) => {
      const creating = profiles.create(input);
      await expect(creating).rejects.toBeInstanceOf(SearchProfileValidationError);
      await expect(creating).rejects.toThrow(message);
      expect(await db.prisma.searchProfile.count()).toBe(0);
    });

    it('rejects a name already taken, ignoring case', async () => {
      await profiles.create({ name: 'Frontend', includeKeywords: ['React'] });
      await expect(profiles.create({ name: 'FRONTEND', includeKeywords: ['Vue'] })).rejects.toThrow(
        SearchProfileNameTakenError,
      );
      await expect(profiles.create({ name: 'Frontend', includeKeywords: ['Vue'] })).rejects.toThrow(
        'A search profile named "Frontend" already exists.',
      );
      expect(await db.prisma.searchProfile.count()).toBe(1);
    });
  });

  describe('find', () => {
    it('finds a profile by exact name, by name ignoring case and by id', async () => {
      const created = await profiles.create({ name: 'Frontend', includeKeywords: ['React'] });

      expect((await profiles.find('Frontend')).id).toBe(created.id);
      expect((await profiles.find(' frontEND ')).id).toBe(created.id);
      expect((await profiles.find(created.id)).name).toBe('Frontend');
      await expect(profiles.find('Backend')).rejects.toThrow(SearchProfileNotFoundError);
      await expect(profiles.find('  ')).rejects.toThrow(SearchProfileNotFoundError);
    });

    it('prefers an id over a profile named like it', async () => {
      const first = await profiles.create({ name: 'First', includeKeywords: ['React'] });
      const impostor = await profiles.create({ name: first.id, includeKeywords: ['Vue'] });

      expect((await profiles.find(first.id)).id).toBe(first.id);
      expect((await profiles.remove(first.id)).id).toBe(first.id);
      expect((await profiles.find(first.id)).id).toBe(impostor.id);
    });
  });

  describe('list', () => {
    it('lists profiles by name and reports a broken one without failing', async () => {
      await profiles.create({ name: 'Zeta', includeKeywords: ['Go'] });
      await profiles.create({ name: 'alpha', includeKeywords: ['Rust'] });
      await db.prisma.searchProfile.create({
        data: { name: 'Broken', includeKeywords: 'react', excludeKeywords: [], workModes: [] },
      });

      const entries = await profiles.list();

      expect(
        entries.map((entry) => [entry.ok ? entry.profile.name : entry.name, entry.ok]),
      ).toEqual([
        ['alpha', true],
        ['Broken', false],
        ['Zeta', true],
      ]);
    });

    it('returns an empty list when there are no profiles', async () => {
      expect(await profiles.list()).toEqual([]);
    });
  });

  describe('remove', () => {
    it('deletes the profile and its matches and keeps its scrape runs', async () => {
      const profile = await profiles.create({ name: 'Frontend', includeKeywords: ['React'] });
      const offer = await db.prisma.jobOffer.create({
        data: {
          source: 'getonbrd',
          externalId: 'job-1',
          url: 'https://example.com/job-1',
          title: 'React Developer',
          company: 'Acme',
        },
      });
      await db.prisma.jobOfferMatch.create({
        data: {
          jobOfferId: offer.id,
          searchProfileId: profile.id,
          matchedKeywords: ['react'],
          relevanceScore: 1,
        },
      });
      const run = await db.prisma.scrapeRun.create({
        data: { source: 'getonbrd', searchProfileId: profile.id },
      });

      expect(await profiles.remove('frontend')).toEqual({
        id: profile.id,
        name: 'Frontend',
        matches: 1,
      });

      expect(await db.prisma.searchProfile.count()).toBe(0);
      expect(await db.prisma.jobOfferMatch.count()).toBe(0);
      expect(await db.prisma.jobOffer.count()).toBe(1);
      expect(
        (await db.prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } })).searchProfileId,
      ).toBeNull();
    });

    it('rejects an unknown profile', async () => {
      await expect(profiles.remove('Nope')).rejects.toThrow(SearchProfileNotFoundError);
    });
  });
});
