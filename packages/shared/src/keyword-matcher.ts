import type { NormalizedJob } from './discovery/normalized-job.js';

export type SynonymGroups = readonly (readonly string[])[];
export const DEFAULT_SYNONYMS: SynonymGroups = [
  ['frontend', 'front-end', 'front end', 'desarrollador frontend', 'react developer'],
  ['fullstack', 'full-stack', 'full stack', 'desarrollador full stack'],
  ['backend', 'back-end', 'back end', 'desarrollador backend'],
];

export function normalizeKeywords(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Compile once per profile. Exclusions apply to titles only; descriptions may mention senior colleagues.
 * Each included keyword contributes its best signal: title 1, tag 0.6, description 0.3.
 * The score is the sum divided by the number of include keywords, bounded to 0–1.
 * Empty include lists match nothing. matchedKeywords and excludedBy contain profile terms.
 */
export function compileKeywordMatcher(
  profile: { includeKeywords: readonly string[]; excludeKeywords: readonly string[] },
  groups: SynonymGroups = DEFAULT_SYNONYMS,
) {
  const normalizedGroups = groups.map((group) => group.map(normalizeKeywords).filter(Boolean));
  const compile = (keywords: readonly string[]) =>
    keywords
      .map((keyword) => {
        const normalized = normalizeKeywords(keyword);
        const synonyms = new Set([normalized]);
        for (const group of normalizedGroups)
          if (group.includes(normalized)) for (const synonym of group) synonyms.add(synonym);
        return { keyword, synonyms: [...synonyms].filter(Boolean) };
      })
      .filter(({ synonyms }) => synonyms.length > 0);
  const includes = compile(profile.includeKeywords);
  const excludes = compile(profile.excludeKeywords);
  const contains = (text: string, phrases: string[]) =>
    phrases.some((phrase) => ` ${text} `.includes(` ${phrase} `));
  return (job: Pick<NormalizedJob, 'title' | 'description' | 'tags'>) => {
    const title = normalizeKeywords(job.title);
    const tags = job.tags.map(normalizeKeywords);
    const description = normalizeKeywords(
      job.description?.text ?? job.description?.html?.replace(/<[^>]*>/g, ' ') ?? '',
    );
    const excludedBy = excludes
      .filter(({ synonyms }) => contains(title, synonyms))
      .map(({ keyword }) => keyword);
    let total = 0;
    const matchedKeywords: string[] = [];
    for (const { keyword, synonyms } of includes) {
      const score = contains(title, synonyms)
        ? 10
        : tags.some((tag) => contains(tag, synonyms))
          ? 6
          : contains(description, synonyms)
            ? 3
            : 0;
      if (score) {
        matchedKeywords.push(keyword);
        total += score;
      }
    }
    return {
      matches: matchedKeywords.length > 0 && excludedBy.length === 0,
      matchedKeywords,
      relevanceScore: includes.length ? total / (10 * includes.length) : 0,
      excludedBy,
    };
  };
}
