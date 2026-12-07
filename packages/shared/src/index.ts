/** Job boards YaJob can collect offers from. */
export const JOB_SOURCES = ['getonbrd', 'linkedin'] as const;

export type JobSource = (typeof JOB_SOURCES)[number];

export function isJobSource(value: string): value is JobSource {
  return (JOB_SOURCES as readonly string[]).includes(value);
}

export * from './contracts/index.js';
