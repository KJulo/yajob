/** Variable that lets the seed run with `NODE_ENV=production`. */
export const ALLOW_PRODUCTION_SEED_VARIABLE = 'ALLOW_PRODUCTION_SEED';

/**
 * Returns why the seed must not run, or `null` when it may. Seeding writes example data, so it
 * refuses a production environment unless `ALLOW_PRODUCTION_SEED=true` opts in explicitly.
 */
export function seedRefusalReason(
  nodeEnv: string,
  environment: Readonly<Record<string, string | undefined>>,
): string | null {
  if (nodeEnv !== 'production' || environment[ALLOW_PRODUCTION_SEED_VARIABLE] === 'true') {
    return null;
  }
  return `Refusing to seed with NODE_ENV=production. Set ${ALLOW_PRODUCTION_SEED_VARIABLE}=true to seed anyway.`;
}
