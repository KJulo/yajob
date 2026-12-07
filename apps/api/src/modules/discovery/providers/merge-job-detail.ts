import type { FullJob, NormalizedJob } from '@yajob/shared';

/**
 * Merges a `fetchDetail()` result onto an existing job (either a search `listing` or a previously
 * stored job being refreshed).
 *
 * A two-phase source's detail endpoint can lack fields that only exist on search listing cards
 * (for example LinkedIn's `published` date: `jobPosting/{id}` only has relative text, while search
 * cards carry `time[datetime]`). A stateless `fetchDetail()` returns `null` (or `[]`) for those
 * fields, so merging preserves any existing non-null / non-empty value from `base` while taking
 * every populated field from `detail`. Composite fields (`salary`, `description`, `seniority`,
 * `published`) are kept whole so sub-fields from different responses are never mixed.
 */
export function mergeJobDetail(base: NormalizedJob, detail: FullJob): FullJob {
  if (base.source !== detail.source || base.externalId !== detail.externalId) {
    throw new Error(
      `Cannot merge detail for ${detail.source}:${detail.externalId} into ${base.source}:${base.externalId}.`,
    );
  }

  const locations = detail.locations.length > 0 ? detail.locations : base.locations;
  const tags = detail.tags.length > 0 ? detail.tags : base.tags;
  const seniority = detail.seniority ?? base.seniority;
  const salary = detail.salary ?? base.salary;
  const description = detail.description ?? base.description;
  const published = detail.published ?? base.published;

  return {
    source: detail.source,
    externalId: detail.externalId,
    url: detail.url,
    detailLevel: 'full',
    title: detail.title,
    company: {
      name: detail.company.name,
      url: detail.company.url ?? base.company.url,
    },
    locationRaw: detail.locationRaw ?? base.locationRaw,
    locations: locations.map((location) => ({ ...location })),
    workMode: detail.workMode ?? base.workMode,
    seniority: seniority === null ? null : { ...seniority },
    employmentType: detail.employmentType ?? base.employmentType,
    salary: salary === null ? null : { ...salary },
    description: description === null ? null : { ...description },
    tags: [...tags],
    published:
      published === null
        ? null
        : { at: new Date(published.at.getTime()), precision: published.precision },
  };
}
