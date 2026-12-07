import { type Prisma, type PrismaClient, WorkMode } from '../generated/prisma/client.js';

/** Example search profile created by the seed, so a fresh install has something to search for. */
export const EXAMPLE_SEARCH_PROFILE = {
  name: 'Fullstack / Frontend',
  includeKeywords: [
    'Fullstack Developer',
    'Full Stack Developer',
    'Frontend Developer',
    'Front-end Developer',
    'Desarrollador Fullstack',
    'Desarrollador Frontend',
  ],
  excludeKeywords: ['Internship', 'Práctica'],
  location: null,
  workModes: [WorkMode.remote, WorkMode.hybrid],
} satisfies Prisma.SearchProfileCreateInput;

/**
 * Creates the example search profile, or resets it to its defaults when it already exists, so the
 * seed can run any number of times.
 */
export function seedExampleSearchProfile(
  prisma: Pick<PrismaClient, 'searchProfile'>,
): Promise<{ id: string; name: string }> {
  const { name, ...fields } = EXAMPLE_SEARCH_PROFILE;
  return prisma.searchProfile.upsert({
    where: { name },
    create: EXAMPLE_SEARCH_PROFILE,
    update: fields,
    select: { id: true, name: true },
  });
}
