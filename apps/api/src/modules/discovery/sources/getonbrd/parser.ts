import { type FullJob, jobSource, NormalizedJobSchema } from '@yajob/shared';
import { z } from 'zod';

const text = z.string().nullable();
const named = z.object({ attributes: z.object({ name: z.string() }) });
const place = z.object({ attributes: z.object({ name: z.string(), country: text.optional() }) });
const relation = <T extends z.ZodType>(schema: T) => z.object({ data: z.array(schema) });
const choice = z.object({
  data: z.object({ attributes: z.object({ name: z.string(), locale_key: z.string() }) }).nullable(),
});
const jobSchema = z.object({
  id: z.string().min(1),
  links: z.object({ public_url: z.url({ protocol: /^https?$/ }) }),
  attributes: z.object({
    title: z.string().trim().min(1),
    company: z.object({
      data: z.object({ id: z.string(), attributes: z.object({ name: z.string().trim().min(1) }) }),
    }),
    remote_modality: text,
    countries: z.array(z.string()),
    location_cities: relation(place),
    location_regions: relation(place),
    location_tenants: relation(place),
    seniority: choice,
    modality: choice,
    tags: relation(named),
    min_salary: z.number().nonnegative().nullable(),
    max_salary: z.number().nonnegative().nullable(),
    published_at: z.number().nullable(),
    description: text,
    description_headline: text,
    functions: text,
    functions_headline: text,
    desirable: text,
    desirable_headline: text,
    benefits: text,
    benefits_headline: text,
    projects: text,
    projects_headline: text.optional(),
  }),
});
export const searchResponseSchema = z.object({
  data: z.array(jobSchema),
  meta: z.object({
    page: z.number().int().nonnegative(),
    total_pages: z.number().int().nonnegative(),
  }),
});
type RawJob = z.infer<typeof jobSchema>;
const clean = (value: string | null | undefined): string | null =>
  value?.trim() ? value.trim() : null;

const seniorityLevels = {
  no_experience: 'entry',
  junior: 'junior',
  semi_senior: 'mid',
  senior: 'senior',
  expert: 'lead',
} as Readonly<Record<string, string | undefined>>;
const employmentTypes = {
  full_time: 'full_time',
  part_time: 'part_time',
  freelance: 'contract',
  internship: 'internship',
} as Readonly<Record<string, string | undefined>>;
const workModes = {
  no_remote: 'onsite',
  hybrid: 'hybrid',
  temporarily_remote: 'remote',
  remote_local: 'remote',
  fully_remote: 'remote',
} as Readonly<Record<string, string | undefined>>;

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

export function normalizeGetOnBrdJob(job: RawJob): FullJob {
  const a = job.attributes;
  const locations = [
    ...a.location_cities.data.map(({ attributes: p }) => ({
      city: clean(p.name),
      region: null,
      country: clean(p.country),
    })),
    ...a.location_regions.data.map(({ attributes: p }) => ({
      city: null,
      region: clean(p.name),
      country: null,
    })),
    ...a.location_tenants.data.map(({ attributes: p }) => ({
      city: null,
      region: null,
      country: clean(p.name),
    })),
  ].filter((p) => p.city !== null || p.region !== null || p.country !== null);
  if (locations.length === 0)
    for (const country of a.countries) {
      const name = clean(country);
      if (name && name !== 'Remote') locations.push({ city: null, region: null, country: name });
    }
  const seniority = a.seniority.data?.attributes;
  const modality = a.modality.data?.attributes;
  const sections = (
    [
      ['description', 'description_headline'],
      ['functions', 'functions_headline'],
      ['desirable', 'desirable_headline'],
      ['benefits', 'benefits_headline'],
      ['projects', 'projects_headline'],
    ] as const
  )
    .flatMap(([body, headline]) => {
      const content = clean(a[body]);
      const heading = clean(a[headline]);
      return content ? [`${heading ? `<h3>${escapeHtml(heading)}</h3>` : ''}${content}`] : [];
    })
    .join('');
  const url = new URL(job.links.public_url);
  url.search = '';
  url.hash = '';
  const result = NormalizedJobSchema.parse({
    source: jobSource('getonbrd'),
    externalId: job.id,
    url: url.href,
    detailLevel: 'full',
    title: a.title,
    company: {
      name: a.company.data.attributes.name,
      url: clean(a.company.data.id)
        ? new URL(`/companies/${encodeURIComponent(a.company.data.id.trim())}`, url.origin).href
        : null,
    },
    locationRaw: null,
    locations,
    workMode: workModes[a.remote_modality ?? ''] ?? null,
    seniority:
      seniority && clean(seniority.name)
        ? {
            raw: clean(seniority.name),
            level: seniorityLevels[seniority.locale_key] ?? null,
          }
        : null,
    employmentType: modality ? (employmentTypes[modality.locale_key] ?? null) : null,
    salary:
      a.min_salary === null && a.max_salary === null
        ? null
        : { raw: null, min: a.min_salary, max: a.max_salary, currency: null, period: null },
    description: sections ? { html: sections, text: null } : null,
    tags: a.tags.data
      .map(({ attributes }) => clean(attributes.name))
      .filter((tag): tag is string => tag !== null),
    published:
      a.published_at === null
        ? null
        : { at: new Date(a.published_at * 1000), precision: 'instant' },
  });
  return { ...result, detailLevel: 'full' };
}
