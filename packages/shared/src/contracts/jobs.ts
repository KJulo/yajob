import { oc } from '@orpc/contract';
import { z } from 'zod';

const workMode = z.enum(['onsite', 'hybrid', 'remote']);
const list = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]),
    z.array(schema).optional(),
  );
const bool = z.preprocess(
  (v) => (v === 'true' ? true : v === 'false' ? false : v),
  z.boolean().optional(),
);
export const JobOfferSchema = z.object({
  id: z.string(),
  title: z.string(),
  company: z.string(),
  source: z.string(),
  workMode: workMode.nullable(),
  locationRaw: z.string().nullable(),
  seniority: z.string().nullable(),
  salaryRaw: z.string().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  salaryCurrency: z.string().nullable(),
  salaryPeriod: z.enum(['hour', 'month', 'year']).nullable(),
  publishedAt: z.iso.datetime().nullable(),
  firstSeenAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  url: z.string(),
  tags: z.array(z.string()),
});
export const JobDetailsSchema = JobOfferSchema.extend({
  description: z.string().nullable(),
  companyUrl: z.string().nullable(),
});
export type JobOffer = z.infer<typeof JobOfferSchema>;
export const JobsListInputSchema = z.object({
  source: list(z.string()),
  since: z.iso.datetime({ offset: true }).optional(),
  keyword: list(z.string().trim().min(1)),
  new: bool,
  includeAll: bool,
  workMode: list(workMode),
  profile: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).optional(),
});
const errors = {
  UNAUTHORIZED: {},
  BAD_REQUEST: {
    data: z
      .object({ field: z.string().optional(), issues: z.array(z.unknown()).optional() })
      .optional(),
  },
  NOT_FOUND: { data: z.object({ resource: z.enum(['profile', 'job', 'source']) }) },
  SERVICE_UNAVAILABLE: {},
};
export const jobsContract = {
  list: oc
    .route({ method: 'GET', path: '/jobs', summary: 'List job offers', tags: ['jobs'] })
    .input(JobsListInputSchema)
    .output(
      z.object({
        items: z.array(JobOfferSchema),
        total: z.number().int().nonnegative(),
        nextCursor: z.string().nullable(),
      }),
    )
    .errors(errors),
  get: oc
    .route({ method: 'GET', path: '/jobs/{id}', summary: 'Get a job offer', tags: ['jobs'] })
    .input(z.object({ id: z.string().min(1) }))
    .output(JobDetailsSchema)
    .errors(errors),
};
