import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CliStreams } from '../src/cli/cli-output.js';
import { displayWidth } from '../src/cli/display-width.js';
import { UTF8_BOM } from '../src/cli/format-csv.js';
import { runCli } from '../src/cli/run-cli.js';
import { createTestDatabase, type TestDatabase } from './database.js';

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function yajob(args: readonly string[]): Promise<CliResult> {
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

function formatLocalDate(date: Date): string {
  const year = date.getFullYear().toString().padStart(4, '0');
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

describe('yajob list and yajob export (end to end)', () => {
  let database: TestDatabase;
  let exportDir: string;
  let previousDatabaseUrl: string | undefined;

  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * 86_400_000);
  const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000);

  const OLD_RUN_AT = daysAgo(14);
  const LATEST_GOB_RUN_AT = hoursAgo(6);
  const FAILED_GOB_RUN_AT = hoursAgo(1);
  const LATEST_LI_RUN_AT = daysAgo(2);

  beforeEach(async () => {
    previousDatabaseUrl = process.env.DATABASE_URL;
    database = await createTestDatabase();
    exportDir = await mkdtemp(join(tmpdir(), 'yajob-export-'));
    process.env.DATABASE_URL = database.url;

    const profile = await database.prisma.searchProfile.create({
      data: {
        name: 'Default Profile',
        includeKeywords: ['React', 'Rust'],
        excludeKeywords: [],
        workModes: [],
      },
    });

    await database.prisma.scrapeRun.createMany({
      data: [
        {
          source: 'getonbrd',
          searchProfileId: profile.id,
          status: 'succeeded',
          startedAt: OLD_RUN_AT,
          finishedAt: OLD_RUN_AT,
        },
        {
          source: 'getonbrd',
          searchProfileId: profile.id,
          status: 'succeeded',
          startedAt: LATEST_GOB_RUN_AT,
          finishedAt: LATEST_GOB_RUN_AT,
        },
        {
          source: 'getonbrd',
          searchProfileId: profile.id,
          status: 'failed',
          startedAt: FAILED_GOB_RUN_AT,
          finishedAt: FAILED_GOB_RUN_AT,
        },
        {
          source: 'linkedin',
          searchProfileId: profile.id,
          status: 'partial',
          startedAt: LATEST_LI_RUN_AT,
          finishedAt: LATEST_LI_RUN_AT,
        },
      ],
    });

    const canonical = await database.prisma.jobOffer.create({
      data: {
        id: 'offer-gob-new',
        source: 'getonbrd',
        externalId: 'practica-frontend',
        url: 'https://www.getonbrd.com/jobs/practica-frontend',
        title: 'Práctica Frontend React',
        company: 'Acme SpA',
        locationRaw: 'Ñuñoa, Santiago, Chile',
        workMode: 'hybrid',
        seniority: 'Junior',
        salaryRaw: '$1,500 USD/month',
        salaryMin: 1500,
        salaryMax: 1800,
        salaryCurrency: 'USD',
        salaryPeriod: 'month',
        tags: ['React', 'Ñuñoa', 'TypeScript'],
        publishedAt: new Date('2026-11-15T00:00:00.000Z'),
        publishedAtPrecision: 'instant',
        firstSeenAt: LATEST_GOB_RUN_AT,
        lastSeenAt: LATEST_GOB_RUN_AT,
      },
    });

    await database.prisma.jobOffer.create({
      data: {
        id: 'offer-li-new',
        source: 'linkedin',
        externalId: '987654321',
        url: 'https://www.linkedin.com/jobs/view/987654321',
        title: 'Backend Engineer',
        company: ' =EvilCorp',
        locationRaw: 'Santiago, Chile',
        workMode: null,
        seniority: 'Senior',
        salaryRaw: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryPeriod: null,
        tags: ['Rust', 'PostgreSQL'],
        publishedAt: null,
        publishedAtPrecision: null,
        firstSeenAt: LATEST_LI_RUN_AT,
        lastSeenAt: LATEST_LI_RUN_AT,
      },
    });

    await database.prisma.jobOffer.create({
      data: {
        id: 'offer-gob-old',
        source: 'getonbrd',
        externalId: 'legacy-java',
        url: 'https://www.getonbrd.com/jobs/legacy-java',
        title: 'Legacy Java Developer',
        company: 'OldCo',
        locationRaw: 'Valparaíso, Chile',
        workMode: 'onsite',
        tags: ['Java'],
        publishedAt: new Date('2026-11-01T00:00:00.000Z'),
        publishedAtPrecision: 'day',
        firstSeenAt: OLD_RUN_AT,
        lastSeenAt: OLD_RUN_AT,
      },
    });

    // Cross-source duplicate (hidden by default)
    await database.prisma.jobOffer.create({
      data: {
        id: 'offer-li-dup',
        source: 'linkedin',
        externalId: 'dup-1',
        url: 'https://www.linkedin.com/jobs/view/dup-1',
        title: 'Práctica Frontend React',
        company: 'Acme SpA',
        workMode: 'hybrid',
        duplicateOfId: canonical.id,
        firstSeenAt: LATEST_LI_RUN_AT,
        lastSeenAt: LATEST_LI_RUN_AT,
      },
    });

    // Unpublished offer (hidden by default)
    await database.prisma.jobOffer.create({
      data: {
        id: 'offer-gob-gone',
        source: 'getonbrd',
        externalId: 'gone-1',
        url: 'https://www.getonbrd.com/jobs/gone-1',
        title: 'Closed Position',
        company: 'GoneCo',
        workMode: 'remote',
        unpublishedAt: LATEST_GOB_RUN_AT,
        firstSeenAt: LATEST_GOB_RUN_AT,
        lastSeenAt: LATEST_GOB_RUN_AT,
      },
    });
  });

  afterEach(async () => {
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    await database.cleanup();
    await rm(exportDir, { recursive: true, force: true });
  });

  describe('yajob list', () => {
    it('prints a formatted table newest first with FOUND = firstSeenAt, hiding duplicates and unpublished offers', async () => {
      const { exitCode, stdout, stderr } = await yajob(['list']);

      expect(exitCode).toBe(0);
      expect(stderr).toBe('');
      const lines = stdout.trimEnd().split('\n');
      expect(lines).toHaveLength(4);
      expect(lines[0]).toMatch(/^TITLE\s+COMPANY\s+SOURCE\s+WORK MODE\s+FOUND\s+URL$/);
      expect(lines[1]).toContain('Práctica Frontend React');
      // FOUND uses firstSeenAt in local time (matching sort order and --since), not publishedAt (2026-11-15).
      expect(lines[1]).toContain(formatLocalDate(LATEST_GOB_RUN_AT));
      expect(lines[1]).not.toContain('2026-11-15');
      // Null workMode prints as `-`.
      expect(lines[2]).toContain('Backend Engineer');
      expect(lines[2]).toContain(formatLocalDate(LATEST_LI_RUN_AT));
      expect(lines[2]).toMatch(/linkedin\s+-\s+/);
      expect(lines[3]).toContain('Legacy Java Developer');
      expect(lines[3]).toContain(formatLocalDate(OLD_RUN_AT));
      expect(stdout).not.toContain('Closed Position');
      expect(stdout).not.toContain('dup-1');
    });

    it('strips C0/C1 controls, bidi controls and spoofing format chars while keeping ZWJ/ZWNJ/emoji and aligning wide columns', async () => {
      const family = '👨\u200D👩\u200D👧';
      const persian = 'برنامه\u200Cنویس';
      const hindi = 'क\u094D\u200Dष';
      await database.prisma.jobOffer.createMany({
        data: [
          {
            id: 'offer-esc',
            source: 'getonbrd',
            externalId: 'esc-test',
            url: 'https://www.getonbrd.com/jobs/esc\u001b]8;;https://evil.test\u0007\u202e\u2066',
            title: '\u001b[31mInjected\tTitle\r\n\u202eLine\u001b[0m',
            company: '\u009b2J\u200b\u200eBadCo',
            workMode: 'remote',
            firstSeenAt: hoursAgo(2),
            lastSeenAt: hoursAgo(2),
          },
          {
            id: 'offer-nfd',
            source: 'getonbrd',
            externalId: 'nfd-test',
            url: 'https://www.getonbrd.com/jobs/nfd',
            // NFD: `a` + combining acute accent (U+0301), length 9 in NFD vs 8 in NFC.
            title: 'Pra\u0301ctica',
            company: 'NormCo',
            workMode: 'remote',
            firstSeenAt: hoursAgo(3),
            lastSeenAt: hoursAgo(3),
          },
          {
            id: 'offer-unicode',
            source: 'getonbrd',
            externalId: 'unicode-test',
            url: 'https://www.getonbrd.com/jobs/unicode',
            title: `日本語 ${persian} ${hindi}`,
            company: `${family} Fam\u00ADCo ❤\uFE0F`,
            workMode: 'remote',
            firstSeenAt: hoursAgo(4),
            lastSeenAt: hoursAgo(4),
          },
        ],
      });

      const { exitCode, stdout } = await yajob(['list', '--limit', '3']);

      expect(exitCode).toBe(0);
      // No C0/C1 control or bidi control characters anywhere in output except newline separators.
      expect(stdout.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Bidi_Control}\u200B\uFEFF]/u);
      expect(stdout).not.toContain('\u202e');
      expect(stdout).not.toContain('\u2066');

      const lines = stdout.trimEnd().split('\n');
      expect(lines).toHaveLength(4);
      expect(lines[1]).toContain('[31mInjected Title Line[0m');
      expect(lines[1]).toContain('2JBadCo');
      expect(lines[1]).toContain('https://www.getonbrd.com/jobs/esc]8;;https://evil.test');
      // NFD title is normalized to NFC and aligns with the header's COMPANY column.
      expect(lines[2]).toContain('Práctica');
      expect(lines[2]).not.toContain('Pra\u0301ctica');
      expect(lines[2]?.indexOf('NormCo')).toBe(lines[0]?.indexOf('COMPANY'));
      // ZWJ family emoji, Persian ZWNJ, Hindi ZWJ, soft hyphen and variation selector stay intact.
      expect(lines[3]).toContain(`日本語 ${persian} ${hindi}`);
      expect(lines[3]).toContain(`${family} Fam\u00ADCo ❤\uFE0F`);
      // CJK + emoji row aligns its COMPANY and SOURCE columns at the same terminal column as the ASCII header.
      const headerCompanyCol = displayWidth(
        (lines[0] ?? '').slice(0, (lines[0] ?? '').indexOf('COMPANY')),
      );
      const unicodeCompanyCol = displayWidth(
        (lines[3] ?? '').slice(0, (lines[3] ?? '').indexOf(`${family} Fam\u00ADCo`)),
      );
      expect(unicodeCompanyCol).toBe(headerCompanyCol);

      const headerSourceCol = displayWidth(
        (lines[0] ?? '').slice(0, (lines[0] ?? '').indexOf('SOURCE')),
      );
      const unicodeSourceCol = displayWidth(
        (lines[3] ?? '').slice(0, (lines[3] ?? '').indexOf('getonbrd')),
      );
      expect(unicodeSourceCol).toBe(headerSourceCol);
    });

    it('includes duplicates and unpublished offers with --all', async () => {
      const { exitCode, stdout } = await yajob(['list', '--all']);

      expect(exitCode).toBe(0);
      expect(stdout).toContain('Closed Position');
      expect(stdout).toContain('https://www.linkedin.com/jobs/view/dup-1');
    });

    it('filters by --source and rejects unknown sources with known ids', async () => {
      const ok = await yajob(['list', '--source', 'linkedin']);
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toContain('Backend Engineer');
      expect(ok.stdout).not.toContain('Práctica Frontend React');

      const both = await yajob(['list', '--source', 'getonbrd,linkedin']);
      expect(both.exitCode).toBe(0);
      expect(both.stdout).toContain('Práctica Frontend React');
      expect(both.stdout).toContain('Backend Engineer');

      const bad = await yajob(['list', '--source', 'indeed']);
      expect(bad.exitCode).toBe(1);
      expect(bad.stdout).toBe('');
      expect(bad.stderr).toContain('Unknown job source: indeed');
      expect(bad.stderr).toContain('getonbrd');
      expect(bad.stderr).toContain('linkedin');
    });

    it('filters by --since and rejects invalid durations', async () => {
      const ok = await yajob(['list', '--since', '7d']);
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toContain('Práctica Frontend React');
      expect(ok.stdout).toContain('Backend Engineer');
      expect(ok.stdout).not.toContain('Legacy Java Developer');

      const bad = await yajob(['list', '--since', '7y']);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain('Invalid duration');
    });

    it('filters by --keyword (accent-insensitive, repeatable and comma-separated)', async () => {
      const accent = await yajob(['list', '--keyword', 'practica']);
      expect(accent.exitCode).toBe(0);
      expect(accent.stdout).toContain('Práctica Frontend React');
      expect(accent.stdout).not.toContain('Backend Engineer');

      const tagAccent = await yajob(['list', '--keyword', 'nunoa']);
      expect(tagAccent.exitCode).toBe(0);
      expect(tagAccent.stdout).toContain('Práctica Frontend React');

      const repeatable = await yajob(['list', '--keyword', 'rust', '--keyword', 'oldco']);
      expect(repeatable.exitCode).toBe(0);
      expect(repeatable.stdout).toContain('Backend Engineer');
      expect(repeatable.stdout).toContain('Legacy Java Developer');
      expect(repeatable.stdout).not.toContain('Práctica Frontend React');

      const comma = await yajob(['list', '--keyword', 'rust,oldco']);
      expect(comma.exitCode).toBe(0);
      expect(comma.stdout).toContain('Backend Engineer');
      expect(comma.stdout).toContain('Legacy Java Developer');

      const combiningOnly = await yajob(['list', '--keyword', '\u0301']);
      expect(combiningOnly.exitCode).toBe(1);
      expect(combiningOnly.stderr).toContain('Invalid keyword "\u0301"');
    });

    it('filters by --new using the latest finished scrape run of each source and profile (ignoring later failed runs)', async () => {
      const { exitCode, stdout } = await yajob(['list', '--new']);

      expect(exitCode).toBe(0);
      expect(stdout).toContain('Práctica Frontend React');
      expect(stdout).toContain('Backend Engineer');
      expect(stdout).not.toContain('Legacy Java Developer');
    });

    it('truncates with --limit and prints a count notice on stderr', async () => {
      const { exitCode, stdout, stderr } = await yajob(['list', '--limit', '2']);

      expect(exitCode).toBe(0);
      expect(stdout.trimEnd().split('\n')).toHaveLength(3);
      expect(stderr).toBe('Showing 2 of 3 offers\n');

      const bad = await yajob(['list', '--limit', '0']);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain('Invalid limit');
    });

    it('prints a friendly line when no offers match', async () => {
      const { exitCode, stdout, stderr } = await yajob(['list', '--keyword', 'nonexistent']);

      expect(exitCode).toBe(0);
      expect(stdout).toBe('No job offers found.\n');
      expect(stderr).toBe('');
    });
  });

  describe('yajob export', () => {
    it('exports UTF-8 CSV with BOM, CRLF, formula guard (incl. leading whitespace) and accents to stdout', async () => {
      const { exitCode, stdout, stderr } = await yajob(['export', '--format', 'csv']);

      expect(exitCode).toBe(0);
      expect(stderr).toBe('');
      expect(stdout.startsWith(UTF8_BOM)).toBe(true);
      const lines = stdout.slice(1).split('\r\n');
      expect(lines[0]).toBe(
        'id,title,company,source,workMode,location,seniority,salaryRaw,salaryMin,salaryMax,salaryCurrency,salaryPeriod,publishedAt,firstSeenAt,lastSeenAt,url,tags',
      );
      expect(lines[1]).toContain('offer-gob-new,Práctica Frontend React,Acme SpA,getonbrd,hybrid');
      expect(lines[1]).toContain('"Ñuñoa, Santiago, Chile"');
      expect(lines[1]).toContain('React; Ñuñoa; TypeScript');
      expect(lines[2]).toContain("' =EvilCorp");
    });

    it('writes a CSV file starting with UTF-8 BOM bytes EF BB BF and reports on stderr', async () => {
      const outPath = join(exportDir, 'offers.csv');
      const { exitCode, stdout, stderr } = await yajob([
        'export',
        '--format',
        'csv',
        '--out',
        outPath,
      ]);

      expect(exitCode).toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toBe(`Exported 3 offers to ${outPath}\n`);

      const bytes = await readFile(outPath);
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = bytes.toString('utf8');
      expect(text).toContain('Práctica Frontend React');
      expect(text).toContain("' =EvilCorp");
    });

    it('exports pretty JSON without BOM and with ISO date strings', async () => {
      const outPath = join(exportDir, 'offers.json');
      const { exitCode, stdout, stderr } = await yajob([
        'export',
        '--format',
        'json',
        '--source',
        'getonbrd',
        '--new',
        '--out',
        outPath,
      ]);

      expect(exitCode).toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toBe(`Exported 1 offer to ${outPath}\n`);

      const bytes = await readFile(outPath);
      expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);

      const parsed = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>[];
      expect(parsed).toEqual([
        {
          id: 'offer-gob-new',
          title: 'Práctica Frontend React',
          company: 'Acme SpA',
          source: 'getonbrd',
          workMode: 'hybrid',
          location: 'Ñuñoa, Santiago, Chile',
          seniority: 'Junior',
          salaryRaw: '$1,500 USD/month',
          salaryMin: 1500,
          salaryMax: 1800,
          salaryCurrency: 'USD',
          salaryPeriod: 'month',
          publishedAt: '2026-11-15T00:00:00.000Z',
          firstSeenAt: LATEST_GOB_RUN_AT.toISOString(),
          lastSeenAt: LATEST_GOB_RUN_AT.toISOString(),
          url: 'https://www.getonbrd.com/jobs/practica-frontend',
          tags: ['React', 'Ñuñoa', 'TypeScript'],
        },
      ]);
    });

    it('exports JSON to stdout when --out is omitted', async () => {
      const { exitCode, stdout, stderr } = await yajob([
        'export',
        '--format',
        'json',
        '--limit',
        '1',
      ]);

      expect(exitCode).toBe(0);
      expect(stderr).toBe('');
      expect(stdout.startsWith(UTF8_BOM)).toBe(false);
      const parsed = JSON.parse(stdout) as { id: string }[];
      expect(parsed.map((item) => item.id)).toEqual(['offer-gob-new']);
    });

    it('rejects missing format, unsupported format, and missing output directory', async () => {
      const missingFormat = await yajob(['export']);
      expect(missingFormat.exitCode).toBe(1);
      expect(missingFormat.stderr).toContain('--format');

      const badFormat = await yajob(['export', '--format', 'xml']);
      expect(badFormat.exitCode).toBe(1);
      expect(badFormat.stderr).toContain('Unsupported format "xml"');

      const missingDir = await yajob([
        'export',
        '--format',
        'csv',
        '--out',
        join(exportDir, 'does-not-exist', 'offers.csv'),
      ]);
      expect(missingDir.exitCode).toBe(1);
      expect(missingDir.stderr).toContain('Output directory does not exist');
    });
  });
});
