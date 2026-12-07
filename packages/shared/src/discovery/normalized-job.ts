import { z } from 'zod';

import { JobSourceSchema } from './job-source.js';

/**
 * Common shape of a job posting, whatever the source. Providers map their source's data to it, the
 * core matches, deduplicates and stores it (`JobOffer` and `JobOfferLocation` in the database).
 * See docs/job-providers.md for the field-by-field mapping.
 *
 * Rules for providers:
 *
 * - Every data field is present. A value the source does not give is `null` (or `[]` for lists),
 *   never guessed: no currency inferred from a `$` sign, no work mode inferred from a title.
 * - Text is kept as published (title, labels, salary text), so normalization can improve later
 *   without fetching again, and so sources that forbid altering their data (GetOnBrd ToS 7.1(c))
 *   are respected.
 * - No personal data: no recruiter or poster names, profile links or "people you know" blocks.
 * - No tracking parameters in URLs.
 */

/** How a job is worked. Same values as the `WorkMode` database enum. */
export const WORK_MODES = ['onsite', 'hybrid', 'remote'] as const;
export const WorkModeSchema = z.enum(WORK_MODES);
export type WorkMode = z.infer<typeof WorkModeSchema>;

/**
 * Common seniority scale. Sources use different scales (GetOnBrd has five levels, LinkedIn six),
 * so each provider maps its labels to the closest level and keeps the label in `raw`. A label that
 * fits no level (LinkedIn's "Not Applicable") maps to `null`.
 */
export const SENIORITY_LEVELS = ['entry', 'junior', 'mid', 'senior', 'lead', 'executive'] as const;
export const SeniorityLevelSchema = z.enum(SENIORITY_LEVELS);
export type SeniorityLevel = z.infer<typeof SeniorityLevelSchema>;

export const EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'temporary',
  'internship',
] as const;
export const EmploymentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;

/** Period a salary amount refers to. Same values as the `SalaryPeriod` database enum. */
export const SALARY_PERIODS = ['hour', 'month', 'year'] as const;
export const SalaryPeriodSchema = z.enum(SALARY_PERIODS);
export type SalaryPeriod = z.infer<typeof SalaryPeriodSchema>;

/**
 * How precise a publication date is. Same values as the `DatePrecision` database enum: `day` when
 * the source only gives the calendar day (stored as midnight UTC), `instant` for a timestamp.
 */
export const DATE_PRECISIONS = ['instant', 'day'] as const;
export const DatePrecisionSchema = z.enum(DATE_PRECISIONS);
export type DatePrecision = z.infer<typeof DatePrecisionSchema>;

/**
 * How complete a normalized job is:
 *
 * - `listing`: built from a search result only. A two-phase provider can fill in more with
 *   `fetchDetail`, so a `null` field may just mean "not fetched yet" (LinkedIn's description,
 *   seniority and employment type).
 * - `full`: built from a complete source payload (a single-phase search result, a two-phase
 *   `fetchDetail` response, or the merged result of a listing and its detail). For a two-phase
 *   source whose detail endpoint lacks listing-only fields (such as LinkedIn's `published` date),
 *   a standalone `fetchDetail` response sets those fields to `null` (or `[]`), and callers merge
 *   it onto the listing or stored job so existing listing-only fields are preserved.
 */
export const DETAIL_LEVELS = ['listing', 'full'] as const;
export const DetailLevelSchema = z.enum(DETAIL_LEVELS);
export type DetailLevel = z.infer<typeof DetailLevelSchema>;

const nullableText = z.string().trim().min(1).nullable();
const httpUrl = z.url({ protocol: /^https?$/ });

/**
 * One place a job is located in, or one area a remote job is open to. Names as published (e.g.
 * `"Chile"`, `"South America"`); at least one level is set. A database `JobOfferLocation` row.
 */
export const JobLocationSchema = z
  .object({ city: nullableText, region: nullableText, country: nullableText })
  .refine((place) => place.city !== null || place.region !== null || place.country !== null, {
    error: 'A location needs a city, a region or a country',
  });

export type JobLocation = z.infer<typeof JobLocationSchema>;

/**
 * Salary as published. `raw` is the text shown by the source (`"€100,000.00/yr - €150,000.00/yr"`)
 * or `null` when the source only gives numbers (GetOnBrd). Amounts are as published, never
 * converted. `currency` (ISO 4217) and `period` are `null` unless the source states them.
 */
export const JobSalarySchema = z
  .object({
    raw: nullableText,
    min: z.number().nonnegative().nullable(),
    max: z.number().nonnegative().nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, { error: 'Must be an ISO 4217 code' })
      .nullable(),
    period: SalaryPeriodSchema.nullable(),
  })
  .refine((salary) => salary.raw !== null || salary.min !== null || salary.max !== null, {
    error: 'A salary needs its text or an amount; use `salary: null` when there is none',
  })
  .refine((salary) => salary.min === null || salary.max === null || salary.min <= salary.max, {
    error: '`min` must not exceed `max`',
  });

export type JobSalary = z.infer<typeof JobSalarySchema>;

/** Description as provided by the source. At least one form is set; HTML is not sanitized yet. */
export const JobDescriptionSchema = z
  .object({ html: nullableText, text: nullableText })
  .refine((description) => description.html !== null || description.text !== null, {
    error: 'A description needs HTML or text; use `description: null` when there is none',
  });

export type JobDescription = z.infer<typeof JobDescriptionSchema>;

export const NormalizedJobSchema = z.object({
  source: JobSourceSchema,
  /** Stable id of the posting within its source (GetOnBrd slug, LinkedIn numeric job id). */
  externalId: z.string().trim().min(1),
  /** Canonical job page, without tracking parameters. Where the user applies, and the credit link. */
  url: httpUrl,
  detailLevel: DetailLevelSchema,

  title: z.string().trim().min(1),
  company: z.object({
    name: z.string().trim().min(1),
    /** Company page on the source. */
    url: httpUrl.nullable(),
  }),

  /** Location text as published (LinkedIn's free text), or `null` when the source only has parts. */
  locationRaw: nullableText,
  /** Parsed places; `[]` when unknown. For a remote job, the areas it is open to. */
  locations: z.array(JobLocationSchema),
  workMode: WorkModeSchema.nullable(),

  seniority: z
    .object({
      /** Label as published, e.g. `"Semi Senior"` or `"Mid-Senior level"`. */
      raw: z.string().trim().min(1),
      level: SeniorityLevelSchema.nullable(),
    })
    .nullable(),
  employmentType: EmploymentTypeSchema.nullable(),
  salary: JobSalarySchema.nullable(),
  description: JobDescriptionSchema.nullable(),
  /** Tags as published; `[]` when the source has none. */
  tags: z.array(z.string().trim().min(1)),

  /** When the source published the job, or `null` when unknown. */
  published: z
    .object({
      at: z.date(),
      precision: DatePrecisionSchema,
    })
    .refine(
      (published) =>
        published.precision === 'instant' ||
        published.at.getTime() === Date.UTC(...utcDay(published.at)),
      { error: 'A day-precision date must be midnight UTC' },
    )
    .nullable(),
});

export type NormalizedJob = z.infer<typeof NormalizedJobSchema>;

/**
 * A job at full detail (`detailLevel: 'full'`). A standalone `fetchDetail()` result from a
 * two-phase source may still leave listing-only fields `null` (or `[]`); merge it onto the listing
 * or stored job to preserve them.
 */
export type FullJob = NormalizedJob & { detailLevel: 'full' };

function utcDay(date: Date): [number, number, number] {
  return [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
}
