import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CliStreams } from '../src/cli/cli-output.js';
import { CoreModule } from '../src/core.module.js';
import { runCli } from '../src/cli/run-cli.js';
import {
  DiscoveryModule,
  ScrapeRunService,
  SearchProfileService,
} from '../src/modules/discovery/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { fakeJob, FakeJobSourceModule } from './fake-job-provider.js';

// `yajob profile` end to end (YAJ-24): each command runs in its own CLI process, as from a shell,
// against one temporary SQLite file, and a profile made with `profile add` drives a scrape.

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function yajob(...args: string[]): Promise<CliResult> {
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
  const exitCode = await runCli(args, { streams });
  return { exitCode, stdout, stderr };
}

describe('yajob profile', () => {
  let db: TestDatabase;
  let previousDatabaseUrl: string | undefined;

  beforeEach(async () => {
    db = await createTestDatabase();
    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
  });

  afterEach(async () => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await db.cleanup();
  });

  it('adds, lists, shows and removes a profile', async () => {
    expect((await yajob('profile', 'list')).stdout).toBe(
      'No search profiles yet. Create one with "yajob profile add".\n',
    );

    const added = await yajob(
      'profile',
      'add',
      'Frontend',
      '--include',
      'Frontend Developer, React',
      '-i',
      'Vue',
      '--exclude',
      'Internship',
      '--location',
      'Chile',
      '--work-mode',
      'remote,Hybrid',
    );
    expect(added.stderr).toBe('');
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toMatch(/^Created search profile "Frontend" \(\w+\)\.\n/);
    expect(added.stdout).toContain('Include:    Frontend Developer, React, Vue\n');
    expect(added.stdout).toContain('Work modes: remote, hybrid\n');

    const listed = await yajob('profile', 'ls');
    expect(listed.stdout.split('\n')).toEqual([
      'NAME      INCLUDE                         EXCLUDE     LOCATION  WORK MODES',
      'Frontend  Frontend Developer, React, Vue  Internship  Chile     remote, hybrid',
      '',
    ]);

    const shown = await yajob('profile', 'show', 'frontend');
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain('Location:   Chile\n');
    expect(shown.stdout).toMatch(/A scrape searches for \d+ terms:\n {2}frontend developer\n/);

    const removed = await yajob('profile', 'rm', 'FRONTEND');
    expect(removed).toEqual({
      exitCode: 0,
      stdout: 'Removed search profile "Frontend" and its 0 matches.\n',
      stderr: '',
    });
    expect(await db.prisma.searchProfile.count()).toBe(0);
  });

  it.each([
    [['profile', 'add', 'Empty'], 'yajob: A profile needs at least one include keyword.\n'],
    [
      ['profile', 'add', 'Beach', '-i', 'Go', '-w', 'beach'],
      'yajob: Unknown work mode "beach". Use: onsite, hybrid, remote.\n',
    ],
    [
      ['profile', 'add', 'Overlap', '-i', 'React', '-x', 'react'],
      'yajob: A keyword cannot be both searched for and excluded: react.\n',
    ],
    [
      ['profile', 'add', 'Front\nend', '-i', 'React'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Front\tend', '-i', 'React'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go\v'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go\nDev'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go\u202eDev'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go\u200bDev'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-x', 'bad\tword'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-x', 'bad\u2066word'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-l', 'Chile\u001b'],
      'yajob: The location cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-l', 'Chile\u202e'],
      'yajob: The location cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-l', 'San\u2028tiago'],
      'yajob: The location cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Front\u00adend', '-i', 'Go'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Front\u200bend', '-i', 'Go'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Front\u3164end', '-i', 'Go'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', '\ufeffReact'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'React\u2028'],
      'yajob: A keyword cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Bad', '-i', 'Go', '-l', 'Chile\u2028'],
      'yajob: The location cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', '\ufeffFrontend', '-i', 'Go'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [
      ['profile', 'add', 'Front\u{e0041}end', '-i', 'Go'],
      'yajob: The name cannot contain invisible or control characters.\n',
    ],
    [['profile', 'show', 'Nope'], 'yajob: Search profile "Nope" does not exist.\n'],
    [['profile', 'remove', 'Nope'], 'yajob: Search profile "Nope" does not exist.\n'],
  ])('fails cleanly: %j', async (args, message) => {
    expect(await yajob(...args)).toEqual({ exitCode: 1, stdout: '', stderr: message });
  });

  it('shows what is stored for a profile that cannot be searched with', async () => {
    await db.prisma.searchProfile.create({
      data: { name: 'Broken', includeKeywords: 'react', excludeKeywords: [], workModes: [] },
    });

    expect((await yajob('profile', 'list')).stdout).toContain('Broken  (invalid profile, see');
    const shown = await yajob('profile', 'show', 'broken');
    expect(shown.exitCode).toBe(1);
    expect(shown.stdout).toContain('Name:       Broken\nID:         ');
    expect(shown.stdout).toContain('Include:    "react"\n');
    expect(shown.stderr).toMatch(
      /^yajob: Search profile "Broken" cannot be searched with: [^\n]+includeKeywords\n$/,
    );
  });

  it('marks stored controls as invalid in list, show, and scrape', async () => {
    await db.prisma.searchProfile.create({
      data: {
        name: 'Unsafe',
        includeKeywords: ['Go\nDev'],
        excludeKeywords: [],
        workModes: [],
        location: 'Chile\t',
      },
    });
    expect((await yajob('profile', 'list')).stdout).toContain('Unsafe  (invalid profile');
    expect((await yajob('profile', 'show', 'Unsafe')).stderr).toContain(
      'include keyword "Go\\nDev" contains control characters',
    );
    expect((await yajob('scrape', '--profile', 'Unsafe')).stderr).toContain(
      'include keyword "Go\\nDev" contains control characters',
    );
  });

  it('loads stored rows with U+200B, U+00AD, or unsafe names and escapes them in list, show, and remove', async () => {
    const row = await db.prisma.searchProfile.create({
      data: {
        name: 'Legacy\u001b\u200b\u00adName',
        includeKeywords: ['React\u200b'],
        excludeKeywords: ['Intern\u200b'],
        location: 'Chile\u200b',
        workModes: [],
      },
    });
    const listed = await yajob('profile', 'list');
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('Legacy\\u001b\\u200b\\u00adName');
    expect(listed.stdout).toContain('React\\u200b');
    expect(listed.stdout).toContain('Intern\\u200b');
    expect(listed.stdout).toContain('Chile\\u200b');
    expect(listed.stdout).not.toContain('(invalid profile');
    expect(listed.stdout).not.toContain('\u001b');
    expect(listed.stdout).not.toContain('\u200b');
    expect(listed.stdout).not.toContain('\u00ad');

    const shown = await yajob('profile', 'show', row.id);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain('Name:       Legacy\\u001b\\u200b\\u00adName\n');
    expect(shown.stdout).toContain('Include:    React\\u200b\n');
    expect(shown.stdout).toContain('Exclude:    Intern\\u200b\n');
    expect(shown.stdout).toContain('Location:   Chile\\u200b\n');
    expect(shown.stdout + shown.stderr).not.toContain('\u001b');
    expect(shown.stdout + shown.stderr).not.toContain('\u200b');
    expect(shown.stdout + shown.stderr).not.toContain('\u00ad');

    const removed = await yajob('profile', 'remove', row.id);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toContain('Removed search profile "Legacy\\u001b\\u200b\\u00adName"');
    expect(removed.stdout).not.toContain('\u001b');
    expect(removed.stdout).not.toContain('\u200b');
    expect(removed.stdout).not.toContain('\u00ad');
  });

  it('preserves whitespace in profile names in profile list while escaping controls and collapsing other columns', async () => {
    await yajob('profile', 'add', 'Front  end', '-i', 'React  Dev', '-l', 'San  tiago');
    await db.prisma.searchProfile.create({
      data: {
        name: 'Bad\u001b  Name',
        includeKeywords: ['Go  Lang'],
        excludeKeywords: [],
        workModes: [],
      },
    });

    const listed = await yajob('profile', 'list');
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout.split('\n')).toEqual([
      'NAME             INCLUDE    EXCLUDE  LOCATION   WORK MODES',
      'Bad\\u001b  Name  Go Lang             anywhere   any',
      'Front  end       React Dev           San tiago  any',
      '',
    ]);
  });

  it('escapes stored names and locations when showing invalid profiles', async () => {
    const row = await db.prisma.searchProfile.create({
      data: {
        name: 'Bad\u001b\u009bName',
        location: 'Chile\u001b[31m\u009b0m',
        includeKeywords: 'invalid',
        excludeKeywords: [],
        workModes: [],
      },
    });
    const shown = await yajob('profile', 'show', row.id);
    expect(shown.stdout).toContain('Name:       Bad\\u001b\\u009bName\n');
    expect(shown.stdout).toContain('Location:   Chile\\u001b[31m\\u009b0m\n');
    expect(shown.stderr).toContain('Search profile "Bad\\u001b\\u009bName"');
    expect(shown.stdout + shown.stderr).not.toContain('\u001b');
    expect(shown.stdout + shown.stderr).not.toContain('\u009b');
  });

  it('keeps quotes and backslashes as typed in invalid profile names', async () => {
    const row = await db.prisma.searchProfile.create({
      data: {
        name: 'My "Dev" \\Profile',
        location: 'San "José" \\CL',
        includeKeywords: 'invalid',
        excludeKeywords: [],
        workModes: [],
      },
    });
    const shown = await yajob('profile', 'show', row.id);
    expect(shown.stdout).toContain('Name:       My "Dev" \\Profile\n');
    expect(shown.stdout).toContain('Location:   San "José" \\CL\n');
    expect(shown.stderr).toContain('Search profile "My "Dev" \\Profile"');
  });

  it('escapes U+009B in stored keywords and work modes when showing invalid profiles', async () => {
    const row = await db.prisma.searchProfile.create({
      data: {
        name: 'C1Keywords',
        includeKeywords: ['Go\u009b31m'],
        excludeKeywords: ['Intern\u009b0m'],
        workModes: ['remote\u009b'],
      },
    });
    const shown = await yajob('profile', 'show', row.id);
    expect(shown.exitCode).toBe(1);
    expect(shown.stdout).toContain('Include:    ["Go\\u009b31m"]\n');
    expect(shown.stdout).toContain('Exclude:    ["Intern\\u009b0m"]\n');
    expect(shown.stdout).toContain('Work modes: ["remote\\u009b"]\n');
    expect(shown.stdout + shown.stderr).not.toContain('\u009b');
  });

  it('trims surrounding control whitespace and Unicode space separators from list options', async () => {
    const result = await yajob(
      'profile',
      'add',
      'Whitespace',
      '-i',
      'Go\t,\u00a0Rust\r,\u3000',
      '-l',
      'Chile\t',
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Include:    Go, Rust\n');
    expect(result.stdout).toContain('Location:   Chile\n');
  });

  it('prints broken profile names containing $-replacement patterns verbatim', async () => {
    const name = "Broken $& $' $$";
    const row = await db.prisma.searchProfile.create({
      data: { name, includeKeywords: 'react', excludeKeywords: [], workModes: [] },
    });

    const shown = await yajob('profile', 'show', name);
    expect(shown.exitCode).toBe(1);
    expect(shown.stderr).toMatch(
      /^yajob: Search profile "Broken \$& \$' \$\$" cannot be searched with: [^\n]+\n$/,
    );
    expect(shown.stderr).not.toContain(row.id);
  });

  it('rejects a duplicate name, ignoring case', async () => {
    await yajob('profile', 'add', 'Frontend', '-i', 'React');
    expect(await yajob('profile', 'add', 'frontend', '-i', 'Vue')).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'yajob: A search profile named "Frontend" already exists.\n',
    });
  });

  it('rejects profile add with name taken when two stored names differ only in case', async () => {
    for (const name of ['FRONTEND', 'Frontend']) {
      await db.prisma.searchProfile.create({
        data: { name, includeKeywords: ['React'], excludeKeywords: [], workModes: [] },
      });
    }

    expect(await yajob('profile', 'add', 'frontend', '-i', 'Vue')).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'yajob: A search profile named "Frontend" already exists.\n',
    });
  });

  it.each([
    [
      ['profile', 'shwo', 'frontend'],
      'yajob: Unknown subcommand "shwo". Run "yajob profile --help".\n',
    ],
    [
      ['profile', 'add', 'Front', 'end', '-i', 'React'],
      'yajob: Too many arguments: "end". Quote a name that contains spaces.\n',
    ],
    [
      ['profile', 'list', 'extra'],
      'yajob: Too many arguments: "extra". Quote a name that contains spaces.\n',
    ],
  ])('rejects extra arguments instead of ignoring them: %j', async (args, message) => {
    const result = await yajob(...args);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(message);
    expect(await db.prisma.searchProfile.count()).toBe(0);
  });

  it('prints its help without a subcommand', async () => {
    const { exitCode, stdout } = await yajob('profile');
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/^Usage: yajob profile/);
    for (const subcommand of ['add', 'list|ls', 'show', 'remove|rm']) {
      expect(stdout).toContain(`  ${subcommand}`);
    }
  });

  it('creates a profile that a scrape uses (acceptance)', async () => {
    const created = await yajob(
      'profile',
      'add',
      'Frontend',
      '-i',
      'Frontend Developer',
      '-x',
      'Internship',
      '-w',
      'remote',
    );
    expect(created.exitCode).toBe(0);

    const moduleRef = await Test.createTestingModule({
      imports: [
        // Built now, so it reads this test's DATABASE_URL (AppModule reads it when imported).
        CoreModule.forRoot({ logDestination: 'stderr' }),
        DiscoveryModule,
        FakeJobSourceModule.register({
          source: 'fake-board',
          jobs: [
            fakeJob('fake-board', { externalId: 'match', title: 'Senior Frontend Developer' }),
            fakeJob('fake-board', { externalId: 'intern', title: 'Frontend Developer Internship' }),
            fakeJob('fake-board', { externalId: 'onsite', workMode: 'onsite' }),
          ],
        }),
      ],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    try {
      const profile = await app.get(SearchProfileService).find('frontend');
      const result = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-board'] });

      expect(result.query.keywords).toContain('frontend developer');
      expect(result.query.workModes).toEqual(['remote']);
      expect(result.runs).toMatchObject([
        { source: 'fake-board', status: 'succeeded', found: 3, matched: 1, inserted: 1 },
      ]);
      const matches = await db.prisma.jobOfferMatch.findMany({ include: { jobOffer: true } });
      expect(matches.map((match) => [match.searchProfileId, match.jobOffer.externalId])).toEqual([
        [profile.id, 'match'],
      ]);
    } finally {
      await app.close();
    }
  });
});
