import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** Job sources that have recorded responses in `docs/sources/fixtures/<source>/`. */
export type FixtureSource = 'getonbrd' | 'linkedin';

const FIXTURES_ROOT = new URL('../../../docs/sources/fixtures/', import.meta.url);

/** Absolute path of a source's fixture folder. */
export function fixtureDir(source: FixtureSource): string {
  return fileURLToPath(new URL(`${source}/`, FIXTURES_ROOT));
}

/** Absolute path of a fixture file, e.g. `fixturePath('getonbrd', 'search-jobs.json')`. */
export function fixturePath(source: FixtureSource, file: string): string {
  return fileURLToPath(new URL(`${source}/${file}`, FIXTURES_ROOT));
}

/** Reads a recorded response as text (HTML, XML or raw JSON). */
export function readFixture(source: FixtureSource, file: string): Promise<string> {
  return readFile(fixturePath(source, file), 'utf8');
}

/**
 * Reads and parses a JSON fixture. The result is `unknown` on purpose: parse it with the same zod
 * schema the provider uses, so the test exercises the real validation.
 */
export async function readJsonFixture(source: FixtureSource, file: string): Promise<unknown> {
  return JSON.parse(await readFixture(source, file)) as unknown;
}
