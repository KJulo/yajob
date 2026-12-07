import type { JobLocation, WorkMode } from '@yajob/shared';

const SPECIAL_LATIN_MAP: Readonly<Record<string, string>> = {
  ß: 'ss',
  ø: 'o',
  ł: 'l',
  æ: 'ae',
  œ: 'oe',
  đ: 'd',
};

/**
 * Matches alphanumeric tokens in job titles while keeping language suffixes like `c++`, `c#` or
 * `f#` attached to a letter token when not followed by another alphanumeric character.
 */
const TITLE_TOKEN_PATTERN = /(?:[\p{L}\p{N}]*\p{L}[+#]+(?![\p{L}\p{N}])|[\p{L}\p{N}]+)/gu;

const BASIC_TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;

/** European gender-inclusivity markers such as `(m/f/d)`, `(w/m/d)`, `[f/m/x]`, `(h/f)`. */
const BRACKETED_GENDER_MARKER =
  /[([\u007b]\s*(?:[mfwdhx]\s*\/\s*[mfwdhx](?:\s*\/\s*[mfwdhx])?|all\s+genders?|any\s+gender)\s*[)\]\u007d]/g;
const TRAILING_GENDER_MARKER =
  /(?:\s*[-–—|/,]\s*|\s+)[mfwdhx]\s*\/\s*[mfwdhx]\s*\/\s*[mfwdhx](?=\s|$)/g;

/** Spanish gender-inclusive endings such as `Desarrollador/a`, `Ingeniero(a)`. */
const SPANISH_GENDER_SUFFIX =
  /(?<=\p{L}{3})(?:\/a|\(a\)|\/as|\(as\)|\/os|\(os\))(?![\p{L}\p{N}])/gu;

/** Work-mode qualifiers commonly appended to titles on boards without a structured work-mode field. */
const WORK_MODE_PHRASE =
  '(?:(?:100%?|full|fully)\\s+)?(?:remote|remoto|remota|hybrid|hibrido|hibrida|on[-\\s]?site|onsite|presencial|teletrabajo)';
const BRACKETED_WORK_MODE = new RegExp(`[([\\{]\\s*${WORK_MODE_PHRASE}\\s*[)\\]\\}]`, 'g');
const TRAILING_WORK_MODE = new RegExp(`(?:\\s*[-–—|/,]\\s*)+${WORK_MODE_PHRASE}\\s*$`, 'g');

/** Two-word tech and seniority compounds normalized to a single canonical token. */
const TITLE_BIGRAM_MAP: Readonly<Record<string, string>> = {
  'front end': 'frontend',
  'back end': 'backend',
  'full stack': 'fullstack',
  'semi senior': 'semisenior',
  'mid level': 'mid',
  'entry level': 'entry',
};

/**
 * Seniority abbreviations canonicalized to their full form.
 *
 * Distinct seniority levels (`junior`, `semisenior`, `mid`, `senior`, `lead`, `staff`, `principal`)
 * are deliberately preserved rather than stripped: companies routinely hire for both a Junior and
 * a Senior role with the same base title in the same city, and collapsing them would create
 * cross-source false positives.
 */
const SENIORITY_ABBREVIATIONS: Readonly<Record<string, string>> = {
  sr: 'senior',
  jr: 'junior',
  ssr: 'semisenior',
};

/** Multi-token corporate legal suffixes stripped from the end of company names (longest first). */
const MULTI_TOKEN_COMPANY_SUFFIXES: readonly (readonly string[])[] = [
  ['s', 'de', 'rl', 'de', 'cv'],
  ['sa', 'de', 'cv'],
  ['sapi', 'de', 'cv'],
  ['s', 'de', 'rl'],
  ['gmbh', 'co', 'kg'],
  ['co', 'kg'],
  ['co', 'ltd'],
  ['pty', 'ltd'],
  ['pte', 'ltd'],
  ['a', 's'],
];

/** Single-token corporate legal suffixes stripped from the end of company names. */
const SINGLE_TOKEN_COMPANY_SUFFIXES: ReadonlySet<string> = new Set([
  'spa',
  'sa',
  'ltda',
  'limitada',
  'eirl',
  'srl',
  'sas',
  'sac',
  'sapi',
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'plc',
  'llp',
  'lp',
  'gmbh',
  'ug',
  'ag',
  'se',
  'sl',
  'slu',
  'sau',
  'sarl',
  'bv',
  'nv',
  'ab',
  'aps',
  'oy',
  'kk',
  'ca',
]);

/** Common country abbreviations and Spanish/German names mapped to their English canonical form. */
const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  usa: 'united states',
  us: 'united states',
  'u s': 'united states',
  'u s a': 'united states',
  'estados unidos': 'united states',
  eeuu: 'united states',
  uk: 'united kingdom',
  'reino unido': 'united kingdom',
  espana: 'spain',
  alemania: 'germany',
  deutschland: 'germany',
  brasil: 'brazil',
  francia: 'france',
  italia: 'italy',
  suiza: 'switzerland',
  schweiz: 'switzerland',
  'paises bajos': 'netherlands',
  holanda: 'netherlands',
  belgica: 'belgium',
  suecia: 'sweden',
  noruega: 'norway',
  dinamarca: 'denmark',
  finlandia: 'finland',
  polonia: 'poland',
  irlanda: 'ireland',
  japon: 'japan',
};

const REMOTE_ONLY_LOCATIONS: ReadonlySet<string> = new Set([
  'remote',
  '100 remote',
  'full remote',
  'fully remote',
  'remoto',
  '100 remoto',
  'remota',
  '100 remota',
  'worldwide',
  'anywhere',
  'global',
  'teletrabajo',
]);

/**
 * Lowers case, folds diacritics (NFD) and transliterates common special Latin characters.
 *
 * Note: this core text normalizer is self-contained for deduplication and can be unified with
 * the keyword engine's text normalizer (YAJ-13) once both land on `main`.
 */
export function foldText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .replaceAll(/[ßøłæœđ]/g, (char) => SPECIAL_LATIN_MAP[char] ?? char);
}

/** Collapses folded text into space-separated alphanumeric tokens. */
export function normalizeBasicText(value: string): string {
  const tokens = foldText(value).match(BASIC_TOKEN_PATTERN);
  return tokens === null ? '' : tokens.join(' ');
}

/**
 * Normalizes a job title for cross-source fingerprinting.
 *
 * - Lowercases, strips accents and collapses punctuation while preserving `c++`/`c#`/`f#`.
 * - Strips gender-inclusivity markers (`(m/f/d)`, `(w/m/d)`, `Desarrollador/a`) and parenthetical
 *   or trailing work-mode qualifiers (`(Remote)`, `- 100% Remoto`, `[Hybrid]`).
 * - Merges common hyphenated compounds (`front-end` -> `frontend`, `full-stack` -> `fullstack`).
 * - Canonicalizes seniority abbreviations (`Sr.` -> `senior`, `Jr.` -> `junior`,
 *   `Ssr.` / `Semi-Senior` -> `semisenior`) while keeping distinct seniority levels separate to
 *   avoid falsely merging concurrent Junior and Senior openings at the same company.
 */
export function normalizeJobTitle(title: string): string {
  const folded = foldText(title);
  const cleaned = folded
    .replaceAll(BRACKETED_GENDER_MARKER, ' ')
    .replaceAll(TRAILING_GENDER_MARKER, ' ')
    .replaceAll(SPANISH_GENDER_SUFFIX, '')
    .replaceAll(BRACKETED_WORK_MODE, ' ')
    .replaceAll(TRAILING_WORK_MODE, '');

  const rawTokens = cleaned.match(TITLE_TOKEN_PATTERN) ?? folded.match(TITLE_TOKEN_PATTERN) ?? [];
  const normalized: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const current = rawTokens[i];
    if (current === undefined) {
      continue;
    }
    const next = rawTokens[i + 1];
    if (next !== undefined) {
      const merged = TITLE_BIGRAM_MAP[`${current} ${next}`];
      if (merged !== undefined) {
        normalized.push(merged);
        i++;
        continue;
      }
    }
    normalized.push(SENIORITY_ABBREVIATIONS[current] ?? current);
  }

  return normalized.join(' ');
}

function endsWithTokens(tokens: readonly string[], suffix: readonly string[]): boolean {
  if (tokens.length <= suffix.length) {
    return false;
  }
  const offset = tokens.length - suffix.length;
  for (let i = 0; i < suffix.length; i++) {
    if (tokens[offset + i] !== suffix[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Normalizes a company name for cross-source fingerprinting.
 *
 * Lowercases, folds accents, collapses dotted legal initialisms (`S.p.A.` -> `spa`, `S.A.` -> `sa`,
 * `L.L.C.` -> `llc`), and iteratively strips trailing corporate legal suffixes (`SpA`, `S.A.`,
 * `Ltda`, `Inc`, `LLC`, `Ltd`, `Corp`, `GmbH`, etc.) as long as at least one name token remains.
 */
export function normalizeCompanyName(name: string): string {
  const folded = foldText(name).replaceAll(/\b(?:[a-z]\.){2,}/g, (match) =>
    match.replaceAll('.', ''),
  );
  const tokens = folded.match(BASIC_TOKEN_PATTERN) ?? [];

  let stripped = true;
  while (stripped && tokens.length > 1) {
    stripped = false;

    for (const suffix of MULTI_TOKEN_COMPANY_SUFFIXES) {
      if (endsWithTokens(tokens, suffix)) {
        tokens.splice(tokens.length - suffix.length, suffix.length);
        stripped = true;
        break;
      }
    }
    if (stripped) {
      continue;
    }

    const last = tokens.at(-1);
    if (last !== undefined && SINGLE_TOKEN_COMPANY_SUFFIXES.has(last)) {
      tokens.pop();
      stripped = true;
    }
  }

  return tokens.join(' ');
}

function normalizeCountry(country: string): string {
  const normalized = normalizeBasicText(country);
  return COUNTRY_ALIASES[normalized] ?? normalized;
}

function normalizeStructuredLocation(location: JobLocation): string {
  const city = location.city === null ? '' : normalizeBasicText(location.city);
  const region = location.region === null ? '' : normalizeBasicText(location.region);
  const country = location.country === null ? '' : normalizeCountry(location.country);

  let value: string;
  if (city !== '' && country !== '') {
    // Prefer city + country and omit region so sources with and without administrative regions
    // (e.g. LinkedIn's "Santiago, Santiago Metropolitan Region, Chile" vs GetOnBrd's "Santiago,
    // Chile") produce the same key.
    value = `${city} ${country}`;
  } else if (region !== '' && country !== '') {
    value = `${region} ${country}`;
  } else if (country !== '') {
    value = country;
  } else if (city !== '') {
    value = city;
  } else {
    value = region;
  }

  if (value === '') {
    return '';
  }
  return REMOTE_ONLY_LOCATIONS.has(value) ? 'remote' : value;
}

function normalizeRawLocation(locationRaw: string): string {
  const segments = locationRaw
    .split(',')
    .map((segment) => normalizeBasicText(segment))
    .filter((segment) => segment !== '');

  if (segments.length === 0) {
    return '';
  }

  if (segments.length === 1) {
    const only = segments[0];
    if (only === undefined) {
      return '';
    }
    if (REMOTE_ONLY_LOCATIONS.has(only)) {
      return 'remote';
    }
    return COUNTRY_ALIASES[only] ?? only;
  }

  const first = segments[0];
  const last = segments.at(-1);
  if (first === undefined || last === undefined) {
    return '';
  }

  const country = COUNTRY_ALIASES[last] ?? last;
  if (REMOTE_ONLY_LOCATIONS.has(first)) {
    return country;
  }
  return `${first} ${country}`;
}

export interface JobLocationFingerprintInput {
  readonly locations: readonly JobLocation[];
  readonly locationRaw: string | null;
  readonly workMode: WorkMode | null;
}

/**
 * Normalizes a job's location for cross-source fingerprinting.
 *
 * Uses structured `locations` when present (preferring `city` + `country`, ignoring `region` when
 * both are known, deduplicated and sorted for order independence). Falls back to `locationRaw` when
 * `locations` is empty. Remote jobs without any geographic location normalize to `'remote'`, while
 * non-remote or unknown-work-mode jobs with no location normalize to `''`.
 */
export function normalizeJobLocation(input: JobLocationFingerprintInput): string {
  const structured = new Set<string>();
  for (const location of input.locations) {
    const normalized = normalizeStructuredLocation(location);
    if (normalized !== '') {
      structured.add(normalized);
    }
  }

  if (structured.size > 0) {
    return [...structured].sort().join('|');
  }

  if (input.locationRaw !== null) {
    const raw = normalizeRawLocation(input.locationRaw);
    if (raw !== '') {
      return raw;
    }
  }

  return input.workMode === 'remote' ? 'remote' : '';
}
