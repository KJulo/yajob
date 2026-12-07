import type { NormalizedJob } from './discovery/normalized-job.js';

export type SynonymGroups = readonly (readonly string[])[];
export interface KeywordProfile {
  includeKeywords: readonly string[];
  excludeKeywords: readonly string[];
}
export interface KeywordMatchResult {
  matches: boolean;
  matchedKeywords: string[];
  relevanceScore: number;
  excludedBy: string[];
}
export type KeywordMatcher = (
  job: Pick<NormalizedJob, 'title' | 'description' | 'tags'>,
) => KeywordMatchResult;

export const DEFAULT_SYNONYMS: SynonymGroups = [
  ['frontend', 'front-end', 'front end'],
  ['fullstack', 'full-stack', 'full stack'],
  ['backend', 'back-end', 'back end'],
  ['developer', 'engineer', 'desarrollador', 'desarrolladora', 'ingeniero', 'ingeniera'],
];

/** Normalize words while retaining punctuation that distinguishes technology names. */
export function normalizeKeywords(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}.+#]+/gu, ' ')
    .replace(/(^|\s)[+#]+|[+#]+(?=\s|$)(?<![\p{L}+#][+#])|\.(?!\p{L})/gu, '$1')
    .trim()
    .replace(/\s+/g, ' ');
}

const entities: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  uuml: 'ü',
};
function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole: string, entity: string) => {
    const key = entity.toLowerCase();
    if (!key.startsWith('#')) return entities[key] ?? whole;
    const value = key.startsWith('#x')
      ? Number.parseInt(key.slice(2), 16)
      : Number.parseInt(key.slice(1), 10);
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
      ? String.fromCodePoint(value)
      : ' ';
  });
}
function htmlText(html: string): string {
  let hidden: string | undefined;
  let position = 0;
  let result = '';
  for (const tag of html.matchAll(/<[^<>]*>/g)) {
    if (!hidden) result += html.slice(position, tag.index);
    position = tag.index + tag[0].length;
    const match = /^<\s*(\/?)\s*([a-z][\w-]*)\b/i.exec(tag[0]);
    const name = match?.[2]?.toLowerCase() ?? '';
    if (hidden) {
      if (match?.[1] && name === hidden) hidden = undefined;
      continue;
    }
    if (!match?.[1] && (name === 'script' || name === 'style')) {
      hidden = name;
      result += '\n';
      continue;
    }
    result += /^(p|li|br|div|h[1-6])$/.test(name) ? '\n' : ' ';
  }
  if (!hidden) result += html.slice(position);
  return decodeEntities(result);
}

function prepareGroups(groups: SynonymGroups): string[][] {
  return groups
    .map((group) => [...new Set(group.map(normalizeKeywords).filter(Boolean))])
    .filter((group) => group.length > 0);
}
function replacePhrase(text: string, phrase: string, replacement: string): string {
  return ` ${text} `.split(` ${phrase} `).join(` ${replacement} `).trim().replace(/\s+/g, ' ');
}
/** Expand sub-phrases for source search queries. Results are normalized and deduplicated. */
export function expandKeywords(
  keywords: readonly string[],
  groups: SynonymGroups = DEFAULT_SYNONYMS,
): string[] {
  const prepared = prepareGroups(groups);
  const results = new Set<string>();
  for (const keyword of keywords) {
    let variants = new Set([normalizeKeywords(keyword)]);
    for (const group of prepared) {
      const next = new Set(variants);
      for (const variant of variants)
        for (const phrase of group) {
          if (!` ${variant} `.includes(` ${phrase} `)) continue;
          for (const replacement of group) next.add(replacePhrase(variant, phrase, replacement));
        }
      variants = next;
    }
    for (const variant of variants) {
      if (variant) results.add(variant);
      if (groups === DEFAULT_SYNONYMS) {
        const role =
          /(?:^| )(developer|engineer|desarrollador|desarrolladora|ingeniero|ingeniera)(?= |$)/.exec(
            variant,
          );
        if (
          role?.[1] &&
          /(?:^| )(?:frontend|front end|fullstack|full stack|backend|back end)(?: |$)/.test(variant)
        ) {
          const withoutRole = replacePhrase(variant, role[1], '');
          results.add(withoutRole);
          results.add(`${role[1]} ${withoutRole}`);
          results.add(`${withoutRole} ${role[1]}`);
        }
      }
    }
  }
  return [...results];
}

/** Compile once per profile. Title exclusions give score zero; descriptions often mention senior colleagues.
 * The strongest field gives 1 (title), 0.6 (tag), or 0.3 (description), plus 0.05 per
 * additional distinct matching keyword, capped at 1. Each keyword counts at most once.
 * Empty include lists match nothing. Returned keywords are the original profile terms.
 * Default role words are optional when paired with a frontend/fullstack/backend term, allowing
 * English and Spanish word order to match. Other phrases retain their word order.
 */
export function compileKeywordMatcher(
  profile: KeywordProfile,
  groups: SynonymGroups = DEFAULT_SYNONYMS,
): KeywordMatcher {
  const prepared = prepareGroups(groups);
  const canonical = (text: string): string => {
    let value = normalizeKeywords(text);
    for (const group of prepared) {
      const first = group[0];
      if (!first) continue;
      for (const phrase of [...group].sort((a, b) => b.length - a.length))
        value = replacePhrase(value, phrase, first);
    }
    return value;
  };
  const compile = (keywords: readonly string[]) => {
    const seen = new Set<string>();
    return keywords.flatMap((keyword) => {
      const normalized = normalizeKeywords(keyword);
      if (!normalized || seen.has(normalized)) return [];
      seen.add(normalized);
      let value = canonical(keyword);
      if (
        groups === DEFAULT_SYNONYMS &&
        /(?:^| )(?:frontend|fullstack|backend)(?: |$)/.test(value)
      ) {
        value = value
          .replace(/(?:^| )developer(?= |$)/g, ' ')
          .trim()
          .replace(/\s+/g, ' ');
      }
      return [{ keyword, phrase: ` ${value} ` }];
    });
  };
  const includes = compile(profile.includeKeywords);
  const excludes = compile(profile.excludeKeywords);
  const segments = (text: string) =>
    text.split(/\n|[!?;]|\.(?=\s|$)/).map((part) => ` ${canonical(part)} `);
  return (job) => {
    const title = segments(job.title);
    const tags = job.tags.flatMap(segments);
    const description = segments(
      job.description?.text ?? (job.description?.html ? htmlText(job.description.html) : ''),
    );
    const contains = (texts: string[], phrase: string) =>
      texts.some((text) => text.includes(phrase));
    const excludedBy = excludes
      .filter(({ phrase }) => contains(title, phrase))
      .map(({ keyword }) => keyword);
    const matchedKeywords: string[] = [];
    let best = 0;
    const matchedPhrases = new Set<string>();
    for (const { keyword, phrase } of includes) {
      const score = contains(title, phrase)
        ? 10
        : contains(tags, phrase)
          ? 6
          : contains(description, phrase)
            ? 3
            : 0;
      if (score) {
        matchedKeywords.push(keyword);
        matchedPhrases.add(phrase);
        best = Math.max(best, score);
      }
    }
    return {
      matches: matchedKeywords.length > 0 && excludedBy.length === 0,
      matchedKeywords,
      relevanceScore: excludedBy.length
        ? 0
        : Math.min(1, (best + Math.max(0, matchedPhrases.size - 1) * 0.5) / 10),
      excludedBy,
    };
  };
}
