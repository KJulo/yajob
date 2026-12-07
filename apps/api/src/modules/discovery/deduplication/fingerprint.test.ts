import { describe, expect, it } from 'vitest';

import { fakeJob } from '../../../../test/fake-job-provider.js';
import { computeJobFingerprint, type JobFingerprintInput } from './fingerprint.js';
import { normalizeCompanyName, normalizeJobLocation, normalizeJobTitle } from './normalize.js';

function input(overrides: Partial<JobFingerprintInput> = {}): JobFingerprintInput {
  return {
    title: 'Senior Frontend Developer',
    company: { name: 'Example Corp' },
    locationRaw: null,
    locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
    workMode: 'remote',
    ...overrides,
  };
}

describe('normalizeJobTitle', () => {
  it('folds case, accents, special Latin characters and punctuation', () => {
    expect(normalizeJobTitle('  Diseño & Ingeniería — Web!  ')).toBe('diseno ingenieria web');
    expect(normalizeJobTitle('Software Entwickler Großsysteme')).toBe(
      'software entwickler grosssysteme',
    );
    expect(normalizeJobTitle('React/JS Engineer')).toBe('react js engineer');
  });

  it('preserves language symbols like C++, C# and F# while splitting standalone +', () => {
    expect(normalizeJobTitle('Senior C++ Developer')).toBe('senior c++ developer');
    expect(normalizeJobTitle('C# / .NET Backend Engineer')).toBe('c# net backend engineer');
    expect(normalizeJobTitle('F# Functional Developer')).toBe('f# functional developer');
    expect(normalizeJobTitle('React + TypeScript Developer')).toBe('react typescript developer');
    expect(normalizeJobTitle('React+TypeScript Developer')).toBe('react typescript developer');
    expect(normalizeJobTitle('Senior C++ Developer')).not.toBe(
      normalizeJobTitle('Senior C# Developer'),
    );
  });

  it('normalizes hyphenated and spaced tech compounds', () => {
    expect(normalizeJobTitle('Front-End Developer')).toBe('frontend developer');
    expect(normalizeJobTitle('Front End Developer')).toBe('frontend developer');
    expect(normalizeJobTitle('Frontend Developer')).toBe('frontend developer');
    expect(normalizeJobTitle('Full-Stack Engineer')).toBe('fullstack engineer');
    expect(normalizeJobTitle('Full Stack Engineer')).toBe('fullstack engineer');
    expect(normalizeJobTitle('Back-End Engineer')).toBe('backend engineer');
  });

  it('strips European and Spanish gender-inclusivity markers without touching tech acronyms', () => {
    expect(normalizeJobTitle('Backend Engineer (m/f/d)')).toBe('backend engineer');
    expect(normalizeJobTitle('Backend Engineer [w/m/d]')).toBe('backend engineer');
    expect(normalizeJobTitle('Backend Engineer - f/m/d')).toBe('backend engineer');
    expect(normalizeJobTitle('Développeur Full Stack (H/F)')).toBe('developpeur fullstack');
    expect(normalizeJobTitle('Staff Engineer (All Genders)')).toBe('staff engineer');
    expect(normalizeJobTitle('Desarrollador/a Frontend')).toBe('desarrollador frontend');
    expect(normalizeJobTitle('Ingeniero(a) de Software')).toBe('ingeniero de software');
    expect(normalizeJobTitle('UI/UX Designer')).toBe('ui ux designer');
    expect(normalizeJobTitle('Q/A Automation Engineer')).toBe('q a automation engineer');
    expect(normalizeJobTitle('React/Angular Developer')).toBe('react angular developer');
  });

  it('strips parenthetical and trailing work-mode qualifiers while keeping role words', () => {
    expect(normalizeJobTitle('Frontend Developer (Remote)')).toBe('frontend developer');
    expect(normalizeJobTitle('Frontend Developer - 100% Remoto')).toBe('frontend developer');
    expect(normalizeJobTitle('Backend Engineer [Hybrid]')).toBe('backend engineer');
    expect(normalizeJobTitle('Fullstack Engineer | On-site')).toBe('fullstack engineer');
    expect(normalizeJobTitle('Software Engineer (Híbrido)')).toBe('software engineer');
    expect(normalizeJobTitle('Software Engineer — Presencial')).toBe('software engineer');
    expect(normalizeJobTitle('Remote Support Engineer')).toBe('remote support engineer');
  });

  it('canonicalizes seniority abbreviations while keeping distinct seniority levels separate', () => {
    expect(normalizeJobTitle('Sr. Frontend Developer')).toBe('senior frontend developer');
    expect(normalizeJobTitle('Sr Frontend Developer')).toBe('senior frontend developer');
    expect(normalizeJobTitle('Jr. Backend Developer')).toBe('junior backend developer');
    expect(normalizeJobTitle('Ssr. Full Stack Developer')).toBe('semisenior fullstack developer');
    expect(normalizeJobTitle('Semi-Senior Full Stack Developer')).toBe(
      'semisenior fullstack developer',
    );
    expect(normalizeJobTitle('Mid-Level Engineer')).toBe('mid engineer');
    expect(normalizeJobTitle('Entry-Level Engineer')).toBe('entry engineer');

    // Distinct seniority levels must NOT collapse into each other.
    expect(normalizeJobTitle('Junior Frontend Developer')).not.toBe(
      normalizeJobTitle('Senior Frontend Developer'),
    );
    expect(normalizeJobTitle('Senior Frontend Developer')).not.toBe(
      normalizeJobTitle('Frontend Developer'),
    );
  });

  it('falls back to original tokens if stripping qualifiers would empty the title', () => {
    expect(normalizeJobTitle('(Remote)')).toBe('remote');
  });
});

describe('normalizeCompanyName', () => {
  it('strips common LATAM, US, UK and European legal entity suffixes', () => {
    expect(normalizeCompanyName('Acme Digital SpA')).toBe('acme digital');
    expect(normalizeCompanyName('Acme Digital S.p.A.')).toBe('acme digital');
    expect(normalizeCompanyName('Banco Ejemplo S.A.')).toBe('banco ejemplo');
    expect(normalizeCompanyName('Banco Ejemplo SA')).toBe('banco ejemplo');
    expect(normalizeCompanyName('Soluciones Tech Ltda.')).toBe('soluciones tech');
    expect(normalizeCompanyName('Soluciones Tech Limitada')).toBe('soluciones tech');
    expect(normalizeCompanyName('Servicios Norte E.I.R.L.')).toBe('servicios norte');
    expect(normalizeCompanyName('Andes Software S.R.L.')).toBe('andes software');
    expect(normalizeCompanyName('Bogotá Labs S.A.S.')).toBe('bogota labs');
    expect(normalizeCompanyName('Norte Tecnología S.A. de C.V.')).toBe('norte tecnologia');
    expect(normalizeCompanyName('Example, Inc.')).toBe('example');
    expect(normalizeCompanyName('Example LLC')).toBe('example');
    expect(normalizeCompanyName('Example L.L.C.')).toBe('example');
    expect(normalizeCompanyName('Example Limited')).toBe('example');
    expect(normalizeCompanyName('Example Corp.')).toBe('example');
    expect(normalizeCompanyName('Beispiel GmbH')).toBe('beispiel');
    expect(normalizeCompanyName('Beispiel GmbH & Co. KG')).toBe('beispiel');
    expect(normalizeCompanyName('Beispiel AG')).toBe('beispiel');
    expect(normalizeCompanyName('Iberia Cloud S.L.')).toBe('iberia cloud');
    expect(normalizeCompanyName('Nordic Tech B.V.')).toBe('nordic tech');
    expect(normalizeCompanyName('Sydney Labs Pty. Ltd.')).toBe('sydney labs');
  });

  it('strips stacked suffixes while never emptying the name or touching non-suffix words', () => {
    expect(normalizeCompanyName('Example Corp., Inc.')).toBe('example');
    expect(normalizeCompanyName('Inc.')).toBe('inc');
    expect(normalizeCompanyName('Limited')).toBe('limited');
    expect(normalizeCompanyName('SA Telecom')).toBe('sa telecom');
    expect(normalizeCompanyName('TechCo')).toBe('techco');
  });

  it('folds case, accents and punctuation', () => {
    expect(normalizeCompanyName('Café & Código S.A.')).toBe('cafe codigo');
    expect(normalizeCompanyName('München Cloud GmbH')).toBe('munchen cloud');
  });
});

describe('normalizeJobLocation', () => {
  it('prefers country + city and ignores region when both are present', () => {
    const withRegion = normalizeJobLocation({
      locations: [{ city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' }],
      locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
      workMode: null,
    });
    const withoutRegion = normalizeJobLocation({
      locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      locationRaw: null,
      workMode: 'onsite',
    });

    expect(withRegion).toBe('santiago chile');
    expect(withoutRegion).toBe('santiago chile');
  });

  it('matches structured city + country with raw location fallback', () => {
    const structured = normalizeJobLocation({
      locations: [{ city: 'Berlin', region: null, country: 'Germany' }],
      locationRaw: null,
      workMode: 'hybrid',
    });
    const rawTwoPart = normalizeJobLocation({
      locations: [],
      locationRaw: 'Berlin, Germany',
      workMode: null,
    });
    const rawThreePart = normalizeJobLocation({
      locations: [],
      locationRaw: 'Berlin, Berlin, Germany',
      workMode: null,
    });

    expect(structured).toBe('berlin germany');
    expect(rawTwoPart).toBe('berlin germany');
    expect(rawThreePart).toBe('berlin germany');
  });

  it('normalizes EN/ES/DE country aliases consistently', () => {
    expect(
      normalizeJobLocation({
        locations: [{ city: 'Madrid', region: null, country: 'España' }],
        locationRaw: null,
        workMode: null,
      }),
    ).toBe('madrid spain');
    expect(
      normalizeJobLocation({
        locations: [],
        locationRaw: 'Madrid, Spain',
        workMode: null,
      }),
    ).toBe('madrid spain');
    expect(
      normalizeJobLocation({
        locations: [{ city: null, region: null, country: 'Alemania' }],
        locationRaw: null,
        workMode: null,
      }),
    ).toBe('germany');
    expect(
      normalizeJobLocation({
        locations: [{ city: null, region: null, country: 'USA' }],
        locationRaw: null,
        workMode: null,
      }),
    ).toBe('united states');
  });

  it('deduplicates and sorts multiple structured locations for order independence', () => {
    const firstOrder = normalizeJobLocation({
      locations: [
        { city: 'Bogotá', region: null, country: 'Colombia' },
        { city: 'Santiago', region: null, country: 'Chile' },
        { city: 'Santiago', region: null, country: 'Chile' },
      ],
      locationRaw: null,
      workMode: 'remote',
    });
    const reversedOrder = normalizeJobLocation({
      locations: [
        { city: 'Santiago', region: null, country: 'Chile' },
        { city: 'Bogota', region: null, country: 'Colombia' },
      ],
      locationRaw: null,
      workMode: 'remote',
    });

    expect(firstOrder).toBe('bogota colombia|santiago chile');
    expect(reversedOrder).toBe(firstOrder);
  });

  it('handles remote jobs without location and keeps them distinct from unknown locations', () => {
    const getonbrdFullyRemote = normalizeJobLocation({
      locations: [],
      locationRaw: null,
      workMode: 'remote',
    });
    const linkedinRawRemote = normalizeJobLocation({
      locations: [],
      locationRaw: 'Remote',
      workMode: null,
    });
    const spanishRawRemote = normalizeJobLocation({
      locations: [],
      locationRaw: '100% Remoto',
      workMode: null,
    });
    const unknownLocation = normalizeJobLocation({
      locations: [],
      locationRaw: null,
      workMode: null,
    });

    expect(getonbrdFullyRemote).toBe('remote');
    expect(linkedinRawRemote).toBe('remote');
    expect(spanishRawRemote).toBe('remote');
    expect(unknownLocation).toBe('');
    expect(getonbrdFullyRemote).not.toBe(unknownLocation);
  });

  it('handles region-only, city-only and "Remote, Country" raw locations', () => {
    expect(
      normalizeJobLocation({
        locations: [{ city: null, region: 'South America', country: null }],
        locationRaw: null,
        workMode: 'remote',
      }),
    ).toBe('south america');
    expect(
      normalizeJobLocation({
        locations: [{ city: 'Valparaíso', region: null, country: null }],
        locationRaw: null,
        workMode: null,
      }),
    ).toBe('valparaiso');
    expect(
      normalizeJobLocation({
        locations: [],
        locationRaw: 'Remote, Chile',
        workMode: null,
      }),
    ).toBe('chile');
  });
});

describe('computeJobFingerprint', () => {
  it('returns a deterministic 64-character lowercase hex SHA-256 digest', () => {
    const first = computeJobFingerprint(input());
    const second = computeJobFingerprint(input());

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  it('matches the same posting across GetOnBrd and LinkedIn despite realistic location and formatting differences', () => {
    // GetOnBrd: locationRaw is null, structured city + country only, workMode set.
    const getonbrdSantiago = fakeJob('getonbrd', {
      title: 'Sr. Front-End Developer',
      company: { name: 'Acme Digital SpA', url: 'https://www.getonbrd.com/companies/acme-digital' },
      locationRaw: null,
      locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      workMode: 'remote',
    });
    // LinkedIn: "City, Administrative Region, Country" with parsed region and workMode: null.
    const linkedinSantiagoParsed = fakeJob('linkedin', {
      title: 'Senior Frontend Developer (Remote)',
      company: { name: 'Acme Digital', url: 'https://www.linkedin.com/company/acme-digital' },
      locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
      locations: [{ city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' }],
      workMode: null,
    });
    // LinkedIn fallback when parser leaves `locations: []` and only keeps `locationRaw`.
    const linkedinSantiagoRawOnly = fakeJob('linkedin', {
      title: 'Senior Frontend Developer - 100% Remoto',
      company: {
        name: 'Acme Digital S.p.A.',
        url: 'https://www.linkedin.com/company/acme-digital',
      },
      locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
      locations: [],
      workMode: null,
    });

    const getonbrdBerlin = fakeJob('getonbrd', {
      title: 'Staff Frontend Engineer',
      company: { name: 'Fixture AI GmbH', url: null },
      locationRaw: null,
      locations: [{ city: 'Berlin', region: null, country: 'Germany' }],
      workMode: 'hybrid',
    });
    const linkedinBerlin = fakeJob('linkedin', {
      title: 'Staff Frontend Engineer (m/f/d)',
      company: { name: 'Fixture AI', url: null },
      locationRaw: 'Berlin, Berlin, Germany',
      locations: [{ city: 'Berlin', region: 'Berlin', country: 'Germany' }],
      workMode: null,
    });

    const expectedSantiago = computeJobFingerprint(getonbrdSantiago);
    expect(expectedSantiago).not.toBeNull();
    expect(computeJobFingerprint(linkedinSantiagoParsed)).toBe(expectedSantiago);
    expect(computeJobFingerprint(linkedinSantiagoRawOnly)).toBe(expectedSantiago);
    expect(computeJobFingerprint(getonbrdBerlin)).toBe(computeJobFingerprint(linkedinBerlin));
  });

  it('returns null when the normalized company or title is empty', () => {
    expect(computeJobFingerprint(input({ company: { name: '---' } }))).toBeNull();
    expect(computeJobFingerprint(input({ company: { name: '   ...   ' } }))).toBeNull();
    expect(computeJobFingerprint(input({ title: '!!!' }))).toBeNull();
  });

  it('fingerprints missing-location jobs when title and company are present without colliding with remote or located jobs', () => {
    const missingLocation = computeJobFingerprint(
      input({ locations: [], locationRaw: null, workMode: null }),
    );
    const remoteWithoutLocation = computeJobFingerprint(
      input({ locations: [], locationRaw: null, workMode: 'remote' }),
    );
    const located = computeJobFingerprint(
      input({ locations: [{ city: 'Santiago', region: null, country: 'Chile' }], workMode: null }),
    );

    expect(missingLocation).toMatch(/^[0-9a-f]{64}$/);
    expect(missingLocation).not.toBe(remoteWithoutLocation);
    expect(missingLocation).not.toBe(located);
  });

  it('produces different fingerprints for different companies, titles or locations', () => {
    const base = computeJobFingerprint(input());

    expect(computeJobFingerprint(input({ company: { name: 'Other Corp' } }))).not.toBe(base);
    expect(computeJobFingerprint(input({ title: 'Junior Frontend Developer' }))).not.toBe(base);
    expect(
      computeJobFingerprint(
        input({ locations: [{ city: 'Berlin', region: null, country: 'Germany' }] }),
      ),
    ).not.toBe(base);
    expect(computeJobFingerprint(input({ locations: [], workMode: 'remote' }))).not.toBe(base);
  });

  it('prevents field-boundary collisions between title, company and location', () => {
    const first = computeJobFingerprint(
      input({
        title: 'Alpha Beta',
        company: { name: 'Gamma' },
        locations: [],
        locationRaw: null,
        workMode: null,
      }),
    );
    const second = computeJobFingerprint(
      input({
        title: 'Alpha',
        company: { name: 'Beta Gamma' },
        locations: [],
        locationRaw: null,
        workMode: null,
      }),
    );

    expect(first).not.toBe(second);
  });
});
