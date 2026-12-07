import { z } from 'zod';

/**
 * Id of a job source, such as `getonbrd` or `linkedin`: lowercase letters, digits and hyphens,
 * starting with a letter, at most 32 characters. Stored in `JobOffer.source` and used in config
 * (`ENABLED_JOB_SOURCES`) and the CLI.
 *
 * It is a branded string rather than a closed union of the known sources, so that adding a source
 * is a new provider module and nothing else: no edit here, no migration. The brand still stops a
 * random string from being used as a source by accident; create one with {@link jobSource} or
 * {@link JobSourceSchema}. The set of sources that exist at runtime is whatever the provider
 * registry holds.
 */
export const JobSourceSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/, {
    error: 'Must be a lowercase id: letters, digits and hyphens, starting with a letter (max 32)',
  })
  .brand<'JobSource'>();

export type JobSource = z.infer<typeof JobSourceSchema>;

export function isJobSource(value: string): value is JobSource {
  return JobSourceSchema.safeParse(value).success;
}

/** Turns a literal such as `'getonbrd'` into a {@link JobSource}. Throws when the id is invalid. */
export function jobSource(value: string): JobSource {
  const result = JobSourceSchema.safeParse(value);
  if (!result.success) {
    throw new TypeError(`Invalid job source id ${JSON.stringify(value)}`);
  }
  return result.data;
}
