import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../../test/database.js';
import type { PrismaService } from '../../../database/index.js';
import { InvalidSearchProfileError, SearchProfileNotFoundError } from '../scrape/search-profile.js';
import {
  AmbiguousSearchProfileError,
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

    it('keeps one of the keywords the keyword engine reads as the same', async () => {
      const profile = await profiles.create({
        name: 'Folded',
        includeKeywords: ['Front-end', 'front end', 'FRONT END'],
        excludeKeywords: ['Práctica', 'Practica', 'práctica.'],
      });
      expect(profile.includeKeywords).toEqual(['Front-end']);
      expect(profile.excludeKeywords).toEqual(['Práctica']);
    });

    it('accepts joiners and trims whitespace around names, keywords and locations', async () => {
      const profile = await profiles.create({
        name: '\t👩‍💻 Jobs\n',
        includeKeywords: ['Go\r'],
        location: 'Chile\t',
      });
      expect(profile).toMatchObject({
        name: '👩‍💻 Jobs',
        includeKeywords: ['Go'],
        location: 'Chile',
      });
      await expect(
        profiles.create({ name: 'A\u200cBC', includeKeywords: ['Go'] }),
      ).resolves.toBeDefined();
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
      [{ name: '\t\n', includeKeywords: ['Go'] }, /name cannot be empty/],
      [{ name: 'x'.repeat(81), includeKeywords: ['Go'] }, /longer than 80/],
      [{ name: 'Front\nend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\r\nend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\tend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: '\u001bFrontend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Frontend\u0000', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u0000end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u001Bend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u007Fend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u0085end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u009Fend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u00adend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u034fend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u061c end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u115fend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u1160end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u17b4end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u17b5end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u180e end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u200e end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u200f end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2061 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2062 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2063 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2064 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2066 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2069 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u200b end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u202e end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2028 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u2029 end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: '\ufeffFrontend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Frontend\ufeff', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: '\u2028Frontend', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Frontend\u2029', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u3164end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\uffa0end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u{e0001}end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u{e0041}end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [{ name: 'Front\u{e007f}end', includeKeywords: ['Go'] }, /invisible or control characters/],
      [
        { name: 'Bad include', includeKeywords: ['Go\nDev'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Bidi include', includeKeywords: ['Go\u202eDev'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Zwsp include', includeKeywords: ['Go\u200bDev'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Tag include', includeKeywords: ['Go\u{e0041}Dev'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Bad exclude', includeKeywords: ['Go'], excludeKeywords: ['In\ttern'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Bidi exclude', includeKeywords: ['Go'], excludeKeywords: ['In\u2066tern'] },
        /keyword cannot contain invisible or control/,
      ],
      [
        { name: 'Bad location', includeKeywords: ['Go'], location: 'Chile\u001b' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Bidi location', includeKeywords: ['Go'], location: 'Chile\u202e' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Zwsp location', includeKeywords: ['Go'], location: 'Chile\u200b' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Isolate location', includeKeywords: ['Go'], location: 'Chile\u2069' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'LineSep location', includeKeywords: ['Go'], location: 'San\u2028tiago' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Filler location', includeKeywords: ['Go'], location: 'Chile\u3164' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Tag location', includeKeywords: ['Go'], location: 'Chile\u{e0041}' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Bom location', includeKeywords: ['Go'], location: '\ufeffChile' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Trailing ls location', includeKeywords: ['Go'], location: 'Chile\u2028' },
        /location cannot contain invisible or control/,
      ],
      [
        { name: 'Trailing ps location', includeKeywords: ['Go'], location: 'Chile\u2029' },
        /location cannot contain invisible or control/,
      ],
      [{ name: 'No keywords', includeKeywords: [] }, /at least one include keyword/],
      [{ name: 'Blank keyword', includeKeywords: ['  '] }, /^A keyword cannot be empty\.$/],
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
      [{ name: 'Punctuation', includeKeywords: ['-'] }, /^Keyword "-" has no letters or digits\.$/],
      [
        // One message per bad keyword, even when it breaks two rules.
        { name: 'Long punctuation', includeKeywords: ['Go', '-'.repeat(120)] },
        /^Keyword "-{30}" has no letters or digits\.$/,
      ],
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
      // The error names the existing profile, not the attempted spelling.
      await expect(profiles.create({ name: 'frontEND', includeKeywords: ['Vue'] })).rejects.toThrow(
        'A search profile named "Frontend" already exists.',
      );
      expect(await db.prisma.searchProfile.count()).toBe(1);
    });

    it('escapes unsafe characters in SearchProfileNameTakenError messages', () => {
      const error = new SearchProfileNameTakenError('Legacy\u001b\u200bName');
      expect(error.profileName).toBe('Legacy\u001b\u200bName');
      expect(error.message).toBe(
        'A search profile named "Legacy\\u001b\\u200bName" already exists.',
      );
    });

    it('reports name taken even when two stored names differ only in case', async () => {
      for (const name of ['FRONTEND', 'Frontend']) {
        await db.prisma.searchProfile.create({
          data: { name, includeKeywords: ['React'], excludeKeywords: [], workModes: [] },
        });
      }

      const creating = profiles.create({ name: 'frontend', includeKeywords: ['Vue'] });
      await expect(creating).rejects.toBeInstanceOf(SearchProfileNameTakenError);
      await expect(creating).rejects.toThrow('A search profile named "Frontend" already exists.');
      expect(await db.prisma.searchProfile.count()).toBe(2);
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

    it('returns the row from the exact-name lookup without fetching it by id', async () => {
      const row = await db.prisma.searchProfile.create({
        data: { name: 'Exact', includeKeywords: ['Go'], excludeKeywords: [], workModes: [] },
      });
      const findUnique = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(row);
      const service = new SearchProfileService({
        searchProfile: { findUnique },
      } as unknown as PrismaService);
      expect((await service.find('Exact')).id).toBe(row.id);
      expect(findUnique).toHaveBeenCalledTimes(2);
      expect(findUnique).toHaveBeenLastCalledWith({ where: { name: 'Exact' } });
    });

    it('selects only id and name on a case-insensitive lookup and fetches the full row only on a hit', async () => {
      const row = await db.prisma.searchProfile.create({
        data: { name: 'Frontend', includeKeywords: ['Go'], excludeKeywords: [], workModes: [] },
      });
      const findUniqueMiss = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const findManyMiss = vi.fn().mockResolvedValueOnce([{ id: row.id, name: row.name }]);
      const missService = new SearchProfileService({
        searchProfile: { findUnique: findUniqueMiss, findMany: findManyMiss },
      } as unknown as PrismaService);
      await expect(missService.find('Missing')).rejects.toThrow(SearchProfileNotFoundError);
      expect(findManyMiss).toHaveBeenCalledExactlyOnceWith({ select: { id: true, name: true } });
      expect(findUniqueMiss).toHaveBeenCalledTimes(2);

      const findUniqueHit = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(row);
      const findManyHit = vi.fn().mockResolvedValueOnce([{ id: row.id, name: row.name }]);
      const hitService = new SearchProfileService({
        searchProfile: { findUnique: findUniqueHit, findMany: findManyHit },
      } as unknown as PrismaService);
      expect((await hitService.find('frontend')).id).toBe(row.id);
      expect(findManyHit).toHaveBeenCalledExactlyOnceWith({ select: { id: true, name: true } });
      expect(findUniqueHit).toHaveBeenLastCalledWith({ where: { id: row.id } });

      // If the row was renamed between the two reads, the second read must not return it.
      const renamedRow = { ...row, name: 'Backend' };
      const findUniqueRenamed = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(renamedRow);
      const findManyRenamed = vi.fn().mockResolvedValueOnce([{ id: row.id, name: row.name }]);
      const renamedService = new SearchProfileService({
        searchProfile: { findUnique: findUniqueRenamed, findMany: findManyRenamed },
      } as unknown as PrismaService);
      await expect(renamedService.find('frontend')).rejects.toThrow(SearchProfileNotFoundError);
    });

    it('refuses a name equal to another profile id', async () => {
      const first = await profiles.create({ name: 'First', includeKeywords: ['React'] });
      await expect(profiles.create({ name: first.id, includeKeywords: ['Vue'] })).rejects.toThrow(
        `"${first.id}" is the id of another search profile; choose another name.`,
      );
      // Names are compared ignoring case, so another spelling of the id is refused too.
      await expect(
        profiles.create({ name: first.id.toUpperCase(), includeKeywords: ['Vue'] }),
      ).rejects.toThrow('is the id of another search profile');
    });

    it('refuses to guess between names that differ only in case', async () => {
      // Only a race between two processes can store these (create() refuses the second one).
      for (const name of ['Frontend', 'FRONTEND']) {
        await db.prisma.searchProfile.create({
          data: { name, includeKeywords: ['React'], excludeKeywords: [], workModes: [] },
        });
      }

      expect((await profiles.find('FRONTEND')).name).toBe('FRONTEND');
      await expect(profiles.find('frontend')).rejects.toThrow(AmbiguousSearchProfileError);
      await expect(profiles.remove('frontend')).rejects.toThrow(AmbiguousSearchProfileError);
      expect(await db.prisma.searchProfile.count()).toBe(2);
    });

    it('refuses a ref that is one profile id and another profile name', async () => {
      const first = await profiles.create({ name: 'First', includeKeywords: ['React'] });
      // Only older rows can be like this: create() refuses such a name.
      await db.prisma.searchProfile.create({
        data: { name: first.id, includeKeywords: ['Vue'], excludeKeywords: [], workModes: [] },
      });

      await expect(profiles.find(first.id)).rejects.toThrow(AmbiguousSearchProfileError);
      await expect(profiles.remove(first.id)).rejects.toThrow(AmbiguousSearchProfileError);
      expect(await db.prisma.searchProfile.count()).toBe(2);
    });

    it('trims, drops empty, and deduplicates stored keywords', async () => {
      await db.prisma.searchProfile.create({
        data: {
          name: 'Untrimmed',
          includeKeywords: ['Go', 'Go\r', '  ', '\tRust\n', 'rust'],
          excludeKeywords: ['Intern\n', 'intern', '   '],
          workModes: [],
        },
      });

      const found = await profiles.find('Untrimmed');
      expect(found.includeKeywords).toEqual(['Go', 'Rust']);
      expect(found.excludeKeywords).toEqual(['Intern']);
    });

    it('keeps pre-existing stored rows with U+200B or U+00AD in names and keywords loadable', async () => {
      const created = await db.prisma.searchProfile.create({
        data: {
          name: 'Legacy\u200b\u00adName',
          includeKeywords: ['React\u200b'],
          excludeKeywords: ['Intern\u200b'],
          location: 'Chile\u200b',
          workModes: [],
        },
      });

      const found = await profiles.find(created.id);
      expect(found).toMatchObject({
        name: 'Legacy\u200b\u00adName',
        includeKeywords: ['React\u200b'],
        excludeKeywords: ['Intern\u200b'],
        location: 'Chile\u200b',
      });
      const listed = await profiles.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.ok).toBe(true);
    });

    it.each([
      [
        'BadInclude',
        { includeKeywords: ['Go\nDev'], excludeKeywords: [], location: null },
        'include keyword "Go\\nDev" contains control characters.',
      ],
      [
        'BadExclude',
        { includeKeywords: ['Go'], excludeKeywords: ['In\ttern'], location: null },
        'exclude keyword "In\\ttern" contains control characters.',
      ],
      [
        'BadLocation',
        { includeKeywords: ['Go'], excludeKeywords: [], location: 'San\ttiago' },
        'location "San\\ttiago" contains control characters.',
      ],
    ])(
      'names the field and escaped value for stored control characters (%s)',
      async (name, fields, expectedMessage) => {
        const created = await db.prisma.searchProfile.create({
          data: { name, ...fields, workModes: [] },
        });

        const finding = profiles.find(created.id);
        await expect(finding).rejects.toBeInstanceOf(InvalidSearchProfileError);
        await expect(finding).rejects.toThrow(expectedMessage);
      },
    );
  });

  describe('list', () => {
    it('lists profiles by name and reports a broken one without failing', async () => {
      await profiles.create({ name: 'Zeta', includeKeywords: ['Go'] });
      await profiles.create({ name: 'alpha', includeKeywords: ['Rust'] });
      await db.prisma.searchProfile.create({
        data: { name: 'Broken', includeKeywords: 'react', excludeKeywords: [], workModes: [] },
      });
      // Parses, but gives no search term: a scrape would refuse it too.
      await db.prisma.searchProfile.create({
        data: { name: 'Empty', includeKeywords: ['-'], excludeKeywords: [], workModes: [] },
      });

      const entries = await profiles.list();

      expect(
        entries.map((entry) => [entry.ok ? entry.profile.name : entry.name, entry.ok]),
      ).toEqual([
        ['alpha', true],
        ['Broken', false],
        ['Empty', false],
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
