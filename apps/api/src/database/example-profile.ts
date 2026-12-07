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
 * Creates the example search profile when no profile with its name exists. An existing profile is
 * left untouched, so the seed can run any number of times without undoing the user's edits.
 */
export async function seedExampleSearchProfile(
  prisma: Pick<PrismaClient, 'searchProfile'>,
): Promise<{ id: string; name: string; created: boolean }> {
  const select = { id: true, name: true } as const;
  const existing = await prisma.searchProfile.findUnique({
    where: { name: EXAMPLE_SEARCH_PROFILE.name },
    select,
  });
  if (existing) {
    return { ...existing, created: false };
  }
  const profile = await prisma.searchProfile.create({ data: EXAMPLE_SEARCH_PROFILE, select });
  return { ...profile, created: true };
}
