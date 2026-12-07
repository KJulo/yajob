import { describe, expect, it } from 'vitest';
import { compileKeywordMatcher, expandKeywords, normalizeKeywords } from './keyword-matcher.js';

const job = (title: string, html: string | null = null, tags: string[] = []) => ({
  title,
  tags,
  description: html === null ? null : { html, text: null },
});
const matcher = (includeKeywords: string[], excludeKeywords: string[] = []) =>
  compileKeywordMatcher({ includeKeywords, excludeKeywords });

describe('keyword matcher', () => {
  it('normalizes Spanish accents and hyphens', () => {
    expect(normalizeKeywords('Práctica Diseño Programación ñ Desarrollador Front-End')).toBe(
      'practica diseno programacion n desarrollador front end',
    );
  });
  it('preserves technology punctuation and word boundaries', () => {
    for (const [term, yes, no] of [
      ['C#', 'C# developer', 'C++ developer'],
      ['C++', 'C++ developer', 'C developer'],
      ['C', 'C developer', 'C# developer'],
      ['.NET', '.NET developer', 'net salary'],
      ['Node.js', 'Node.js developer', 'Node developer'],
      ['java', 'java developer', 'javascript developer'],
      ['F#', 'F# developer', 'F developer'],
    ] as const) {
      expect(matcher([term])(job(yes)).matches).toBe(true);
      expect(matcher([term])(job(no)).matches).toBe(false);
    }
    expect(normalizeKeywords('React.')).toBe('react');
  });
  it('matches role and frontend/fullstack synonyms in both languages', () => {
    const profile = [
      'Fullstack Developer',
      'Full Stack Developer',
      'Frontend Developer',
      'Front-end Developer',
      'Desarrollador Fullstack',
      'Desarrollador Frontend',
    ];
    for (const title of [
      'Front-End Developer',
      'Desarrolladora Frontend',
      'Ingeniero Full Stack',
      'Frontend',
      'Fullstack Engineer',
    ])
      expect(matcher(profile)(job(title)).matches).toBe(true);
    expect(matcher(['Desarrollador Front-End'])(job('Frontend')).matches).toBe(true);
    expect(matcher(['react developer'])(job('Angular Frontend Engineer')).matches).toBe(false);
    expect(expandKeywords(['Frontend Developer'])).toContain('front end ingeniera');
  });
  it('keeps role words in job text when a technology term is present', () => {
    for (const title of ['Backend Software Engineer', 'Frontend Software Engineer']) {
      expect(matcher(['Software Engineer'])(job(title)).matches).toBe(true);
    }
    expect(matcher(['React Developer'])(job('Frontend / React Developer')).matches).toBe(true);
    expect(
      matcher(['Java Developer'])(
        job('Other', '<p>Java Developer working with our frontend team</p>'),
      ).matches,
    ).toBe(true);
    expect(matcher(['Backend'], ['Lead Engineer'])(job('Backend Lead Engineer'))).toMatchObject({
      matches: false,
      excludedBy: ['Lead Engineer'],
      relevanceScore: 0,
    });
  });
  it('decodes HTML entities and ignores script and style content', () => {
    for (const [term, html] of [
      ['programación', 'Programaci&oacute;n'],
      ['front end', 'front&nbsp;end'],
      ['C#', 'C&#35;'],
      ['diseño', 'dise&#xF1;o'],
    ] as const)
      expect(matcher([term])(job('Other', html)).matches).toBe(true);
    expect(
      matcher(['secret'])(job('Other', '<script>secret</script><style>secret</style>visible'))
        .matches,
    ).toBe(false);
    expect(
      matcher(['react developer'])(job('Other', '<p>React.</p><p>Developer</p>')).matches,
    ).toBe(false);
    expect(matcher(['react developer'])(job('Other', '<p>React Developer</p>')).matches).toBe(true);
  });
  it('handles empty includes, title exclusions, deduplication and best signals', () => {
    expect(matcher([])(job('Frontend')).matches).toBe(false);
    expect(matcher(['frontend'], ['senior'])(job('Senior Frontend'))).toMatchObject({
      matches: false,
      relevanceScore: 0,
      excludedBy: ['senior'],
    });
    expect(
      matcher(['react', 'React', 'java'])(job('Other', '<p>React Java</p>', ['React'])),
    ).toMatchObject({ matches: true, matchedKeywords: ['react', 'java'], relevanceScore: 0.65 });
    expect(matcher(['react'])(job('React', '<p>React</p>', ['React'])).relevanceScore).toBe(1);
  });
  it('handles long malformed descriptions promptly', () => {
    const start = performance.now();
    expect(matcher(['react'])(job('Other', '<'.repeat(200_000) + ' react')).matches).toBe(true);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
