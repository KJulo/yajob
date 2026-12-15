import { describe, expect, it } from 'vitest';

import { escapeTerminalText } from '../modules/discovery/index.js';
import {
  EMOJI_DEFAULT_VARIATION_BASES,
  formatTable,
  sanitizeTerminalCell,
  sanitizeTerminalUrl,
} from './format-table.js';

describe('emoji default variation bases', () => {
  it('contains only emoji-presentation bases without an RGI U+FE0F sequence', () => {
    const bases: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += 1) {
      const char = String.fromCodePoint(code);
      if (EMOJI_DEFAULT_VARIATION_BASES.test(char)) bases.push(char);
    }
    expect(bases).toHaveLength(152);
    for (const base of bases) {
      expect(/^\p{Emoji_Presentation}$/u.test(base)).toBe(true);
      expect(/^\p{RGI_Emoji}$/v.test(`${base}\uFE0F`)).toBe(false);
    }
  });
});

describe('sanitizeTerminalCell', () => {
  it('keeps family emoji ZWJ sequences and variation selectors intact', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(sanitizeTerminalCell(`${family} Family Co`)).toBe(`${family} Family Co`);
    expect(sanitizeTerminalCell('I ❤\uFE0F TS')).toBe('I ❤\uFE0F TS');
  });

  it('keeps Persian ZWNJ and Hindi ZWJ/ZWNJ shaping characters intact', () => {
    const persian = 'برنامه\u200Cنویس';
    const hindiZwj = 'क\u094D\u200Dष';
    const hindiZwnj = 'क\u094D\u200Cष';

    expect(sanitizeTerminalCell(persian)).toBe(persian);
    expect(sanitizeTerminalCell(hindiZwj)).toBe(hindiZwj);
    expect(sanitizeTerminalCell(hindiZwnj)).toBe(hindiZwnj);
  });

  it('strips C0/C1 controls after collapsing CR/LF/TAB into spaces', () => {
    expect(sanitizeTerminalCell('\u001b[31mHello\tWorld\r\nNext\u0007\u009b2J\u007f')).toBe(
      '[31mHello World Next2J',
    );
  });

  it('turns VT, FF, NEL, U+2028 and U+2029 into spaces instead of gluing words or passing through', () => {
    expect(sanitizeTerminalCell('One\vTwo\fThree\u0085Four\u2028Five\u2029Six')).toBe(
      'One Two Three Four Five Six',
    );
    expect(sanitizeTerminalCell('\u2028Start\v\f\u0085\u2028\u2029End\u2029')).toBe('Start End');
  });

  it('strips bidi embeddings, overrides, isolates and directional marks', () => {
    const allBidi = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    expect(sanitizeTerminalCell(`Safe${allBidi}Text`)).toBe('SafeText');
  });

  it('strips soft hyphens, tag characters and all other Unicode format characters besides ZWJ/ZWNJ', () => {
    const otherCf =
      '\u00AD\u180E\u200B\u2060\u2061\u2064\u206A\u206F\uFEFF\uFFF9\uFFFB\u{E0001}\u{E0041}\u{E007F}';
    expect(sanitizeTerminalCell(`Foo${otherCf}Bar`)).toBe('FooBar');
  });

  it('normalizes NFD accents to NFC and trims surrounding whitespace', () => {
    expect(sanitizeTerminalCell('  Pra\u0301ctica  ')).toBe('Práctica');
  });

  it('collapses whitespace runs after stripping controls so cells cannot mimic a column break', () => {
    expect(sanitizeTerminalCell('Foo  Bar   Baz')).toBe('Foo Bar Baz');
    expect(sanitizeTerminalCell('Foo \u001b Bar \u200b Baz \n Qux')).toBe('Foo Bar Baz Qux');
    expect(sanitizeTerminalCell('Wide\u3000Space\u00A0\u00A0NBSP')).toBe('Wide Space NBSP');
  });

  it('collapses whitespace runs separated by zero-width code points into a single space', () => {
    expect(sanitizeTerminalCell('Acme \u200D Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('Acme \u200C Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('Acme \u200D\u200C  \u200D Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('Acme \u034F Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('Acme \uFE0F Inc')).toBe('Acme Inc');
  });

  it('strips leading and trailing zero-width edge sequences before trimming without dropping final marks on visible chars', () => {
    expect(sanitizeTerminalCell('\u200D  Acme')).toBe('Acme');
    expect(sanitizeTerminalCell('\u034F  Acme  \u200D')).toBe('Acme');
    expect(sanitizeTerminalCell('Acme  \u034F')).toBe('Acme');
    expect(sanitizeTerminalCell('Acme\u200D')).toBe('Acme');
    expect(sanitizeTerminalCell('🚀 Labs x\u0301')).toBe('🚀 Labs x\u0301');
    expect(sanitizeTerminalCell('FamCo ❤\uFE0F')).toBe('FamCo ❤\uFE0F');
  });

  it('maps standalone blank filler characters to spaces while keeping conjoining jamo syllables intact', () => {
    expect(sanitizeTerminalCell('A\u115FB\u1160C\u3164D\uFFA0E\u2800F')).toBe('A B C D E F');
    expect(sanitizeTerminalCell('\u2800 Foo\u3164\u2800Bar \uFFA0')).toBe('Foo Bar');
    expect(sanitizeTerminalCell('Acme\u3164\u200D\u2800Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('\u115F\u1160')).toBe('');
    expect(sanitizeTerminalCell('Acme\u115F\u1160Inc')).toBe('Acme Inc');
    expect(sanitizeTerminalCell('\u115F\u1161\u11A8')).toBe('\u115F\u1161\u11A8');
    expect(sanitizeTerminalCell('\u1100\u1160\u11A8')).toBe('\u1100\u1160\u11A8');
  });

  it('keeps Hangul Jamo Extended-A choseong and Extended-B jungseong syllables intact', () => {
    expect(sanitizeTerminalCell('\uA960\u1160 x')).toBe('\uA960\u1160 x');
    expect(sanitizeTerminalCell('x \uA960\u1160')).toBe('x \uA960\u1160');
    expect(sanitizeTerminalCell('\u115F\uD7B0 x')).toBe('\u115F\uD7B0 x');
    expect(sanitizeTerminalCell('A\u115FB')).toBe('A B');
    expect(sanitizeTerminalCell('A\u1160B')).toBe('A B');
  });

  it('strips lone surrogates while preserving valid surrogate pairs', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(sanitizeTerminalCell('A\uD83DB\uDC68C')).toBe('ABC');
    expect(sanitizeTerminalCell('A\uDC68\uD83DB')).toBe('AB');
    expect(sanitizeTerminalCell(`🚀\uD800 \uDFFF ${family}`)).toBe(`🚀 ${family}`);
  });

  it('sanitizes long runs of joiners and combining marks in linear time', () => {
    const manyJoiners = `a${'\u200D'.repeat(50_000)}b`;
    const manyInterleaved = `a${'\u200C\u0301'.repeat(50_000)}b`;
    const spacedJoiners = `a ${'\u200D'.repeat(50_000)} b`;
    const edgeJoiners = `${'\u200D'.repeat(50_000)}  a  ${'\u200D'.repeat(50_000)}`;

    const startedAt = performance.now();
    expect(sanitizeTerminalCell(manyJoiners)).toBe(manyJoiners);
    expect(sanitizeTerminalCell(manyInterleaved)).toBe(manyInterleaved);
    expect(sanitizeTerminalCell(spacedJoiners)).toBe('a b');
    expect(sanitizeTerminalCell(edgeJoiners)).toBe('a');
    expect(performance.now() - startedAt).toBeLessThan(2000);
  });
});

describe('sanitizeTerminalUrl', () => {
  it('percent-encodes ZWJ, ZWNJ, and all other non-ASCII code points to standard URI form', () => {
    expect(sanitizeTerminalUrl('https://example.com/jobs/eng\u200Dineer\u200C-role')).toBe(
      'https://example.com/jobs/eng%E2%80%8Dineer%E2%80%8C-role',
    );
    expect(sanitizeTerminalUrl('https://example.com/👨\u200D👩\u200D👧')).toBe(
      'https://example.com/%F0%9F%91%A8%E2%80%8D%F0%9F%91%A9%E2%80%8D%F0%9F%91%A7',
    );
  });

  it('percent-encodes accented paths without NFC-normalizing so NFD stays distinct from NFC', () => {
    const nfc = sanitizeTerminalUrl('https://example.com/jobs/pr\u00E1ctica');
    const nfd = sanitizeTerminalUrl('https://example.com/jobs/pra\u0301ctica');
    expect(nfc).toBe('https://example.com/jobs/pr%C3%A1ctica');
    expect(nfd).toBe('https://example.com/jobs/pra%CC%81ctica');
    expect(nfd).not.toBe(nfc);
    expect(formatTable([['URL'], [nfd]])).toEqual(['URL', nfd]);
  });

  it('trims surrounding whitespace, punycode-encodes http/https hosts, and falls back for other URLs', () => {
    expect(
      sanitizeTerminalUrl(
        'https://example.com/jobs/\u001b]8;;https://evil.test\u0007\u202e\u00ad\u2060\uD800\u200c \va\u2028\u200b\u2800 b',
      ),
    ).toBe(
      'https://example.com/jobs/%1B]8;;https://evil.test%07%E2%80%AE%C2%AD%E2%81%A0%EF%BF%BD%E2%80%8C%20%0Ba%E2%80%A8%E2%80%8B%E2%A0%80%20b',
    );
    expect(sanitizeTerminalUrl('  https://example.com/a  ')).toBe('https://example.com/a');
    expect(sanitizeTerminalUrl('  https://example.com/a\uDFFFb  ')).toBe(
      'https://example.com/a%EF%BF%BDb',
    );
    expect(sanitizeTerminalUrl('\ufeffhttps://example.com/a')).toBe(
      '%EF%BB%BFhttps://example.com/a',
    );
    expect(sanitizeTerminalUrl('https://example.com/a\u2028')).toBe(
      'https://example.com/a%E2%80%A8',
    );
    expect(sanitizeTerminalUrl('  https://bücher.example/jobs/práctica  ')).toBe(
      'https://xn--bcher-kva.example/jobs/pr%C3%A1ctica',
    );
    expect(sanitizeTerminalUrl('http://例え.jp/path?q=1')).toBe('http://xn--r8jz45g.jp/path?q=1');
    expect(sanitizeTerminalUrl('  ftp://bücher.example/file name  ')).toBe(
      'ftp://b%C3%BCcher.example/file%20name',
    );
    expect(sanitizeTerminalUrl('  not a url  ')).toBe('not%20a%20url');
    expect(sanitizeTerminalUrl('https://example.com/jobs/a%20b?q=100%25#top')).toBe(
      'https://example.com/jobs/a%20b?q=100%25#top',
    );
  });

  it('keeps clean ASCII URLs intact', () => {
    expect(sanitizeTerminalUrl('https://www.getonbrd.com/jobs/practica-frontend?page=1#top')).toBe(
      'https://www.getonbrd.com/jobs/practica-frontend?page=1#top',
    );
  });
});

describe('formatTable', () => {
  it('pads every column to its widest cell', () => {
    expect(
      formatTable([
        ['SOURCE', 'STATUS'],
        ['getonbrd', 'enabled'],
        ['x', 'disabled'],
      ]),
    ).toEqual(['SOURCE    STATUS', 'getonbrd  enabled', 'x         disabled']);
  });

  it('leaves no trailing whitespace when the last cells are empty', () => {
    expect(
      formatTable([
        ['a', 'long', ''],
        ['bb', '', ''],
      ]),
    ).toEqual(['a   long', 'bb']);
  });

  it('returns no lines for no rows', () => {
    expect(formatTable([])).toEqual([]);
  });

  it('aligns CJK, emoji, Hindi, Persian ZWNJ and combining-mark rows with ASCII rows', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(
      formatTable([
        ['TITLE', 'COMPANY', 'SOURCE'],
        ['Senior Dev', 'Acme', 'getonbrd'],
        ['中文開発', `${family} Co`, 'linkedin'],
        ['می\u200Cخواهم', 'Pra\u0301ctica', 'getonbrd'],
        ['हिन्दी', '🚀 Labs x\u0301', 'linkedin'],
      ]),
    ).toEqual([
      'TITLE       COMPANY    SOURCE',
      'Senior Dev  Acme       getonbrd',
      `中文開発    ${family} Co      linkedin`,
      'می\u200Cخواهم     Práctica   getonbrd',
      'हिन्दी       🚀 Labs x\u0301  linkedin',
    ]);
  });

  it('sanitizes controls, soft hyphens, lone surrogates, whitespace runs, TABs and Unicode line breaks in every cell before measuring', () => {
    expect(
      formatTable([
        ['NAME', 'INCLUDE', 'LOCATION'],
        ['Soft\u00ADHyphen', 'foo\tbar', 'A\vB\fC\u0085D'],
        ['\u001b[31mRed\u202E', 'line1\u2028line2', 'para1\u2029para2'],
        ['Lone\uD800Surr\uDFFF', 'a  b \u001b c', 'ok'],
      ]),
    ).toEqual([
      'NAME        INCLUDE      LOCATION',
      'SoftHyphen  foo bar      A B C D',
      '[31mRed     line1 line2  para1 para2',
      'LoneSurr    a b c        ok',
    ]);
  });

  it('preserves whitespace in columns opted into preserveWhitespaceColumns while escaping blank fillers, normalizing NFC, and collapsing other columns', () => {
    expect(
      formatTable(
        [
          ['NAME', 'INCLUDE'],
          ['Front  end', 'React  Dev'],
          ['A\u2800\u2800B', 'Go   Lang'],
          ['Pra\u0301ctica  1', 'Type   Script'],
          ['Tab\there\nnext', 'x'],
        ],
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual([
      'NAME                     INCLUDE',
      'Front  end               React Dev',
      'A\\u2800\\u2800B           Go Lang',
      'Práctica  1              Type Script',
      'Tab\\u0009here\\u000anext  x',
    ]);
  });

  it('prints profile names that differ only in their blanks differently', () => {
    const names = ['a b', 'a\u00A0b', 'a\u2003b', 'a\u3000b', 'a\u2800b'];
    const rows = formatTable(
      names.map((name) => [name]),
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual(['a b', 'a\\u00a0b', 'a\\u2003b', 'a\\u3000b', 'a\\u2800b']);
    expect(new Set(rows).size).toBe(names.length);
  });

  it('passes backslashes and upstream escapeTerminalText escapes through unchanged', () => {
    expect(formatTable([['Bad\\u001b  Name']], { preserveWhitespaceColumns: [0] })).toEqual([
      'Bad\\u001b  Name',
    ]);
  });

  it('escapes leading zero-width code points and a trailing lone ZWJ/ZWNJ edge in profile names so they stay distinct', () => {
    const rows = formatTable(
      [['Acme'], ['Acme\u200D'], ['\u0301Acme'], ['Acme\u200C\u0301'], ['\u{E0100}x']],
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual([
      'Acme',
      'Acme\\u200d',
      '\\u0301Acme',
      'Acme\\u200c\\u0301',
      '\\u{e0100}x',
    ]);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it('escapes zero-width code points that follow an escaped blank in profile names', () => {
    expect(
      formatTable([['x\u00A0\uFE0F'], ['x\u3000\u200B\u0301y'], ['x\u2800\u200D\u0301\uFE0Fy']], {
        preserveWhitespaceColumns: [0],
      }),
    ).toEqual(['x\\u00a0\\ufe0f', 'x\\u3000\\u0301y', 'x\\u2800\\u200d\\u0301\\ufe0fy']);
  });

  it('escapes marks following upstream and literal escapes before normalization', () => {
    const names = [
      escapeTerminalText('x\u3164'),
      `${escapeTerminalText('x\u3164')}\uFE0F`,
      `${escapeTerminalText('x\u200B')}\u0307`,
      '\\u0041\u0301',
      '\\u{e0001}\uFE0F',
      '\\u00AA\u0301',
      '\\u{E0001}\uFE0F',
    ];
    const rows = formatTable(
      names.map((name) => [name]),
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual([
      'x\\u3164',
      'x\\u3164\\ufe0f',
      'x\\u200b\\u0307',
      '\\u0041\\u0301',
      '\\u{e0001}\\ufe0f',
      '\\u00AA\\u0301',
      '\\u{E0001}\\ufe0f',
    ]);
    expect(rows[0]).not.toBe(rows[1]);
  });

  it('escapes joiners and variation selectors adjacent to ASCII in profile names', () => {
    const names = ['Acme', 'Ac\u200Dme', 'Ac\u200Cme', 'Acme\uFE0F', 'Acme \u200Dx'];
    const rows = formatTable(
      names.map((name) => [name]),
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual(['Acme', 'Ac\\u200dme', 'Ac\\u200cme', 'Acme\\ufe0f', 'Acme \\u200dx']);
    expect(new Set(rows).size).toBe(names.length);
  });

  it('escapes zero-width runs following a final-pass escape while preserving keycaps', () => {
    const names = ['Ac\u200D\u0301me', 'A\uFE0F\uFE0E', 'A\uFE0F\u20E3', '1\uFE0F\u20E3'];
    expect(
      formatTable(
        names.map((name) => [name]),
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual(['Ac\\u200d\\u0301me', 'A\\ufe0f\\ufe0e', 'A\\ufe0f\\u20e3', '1\uFE0F\u20E3']);
  });

  it('uses visible bases and following characters to distinguish marks and joiners', () => {
    const names = [
      'q\u0303\uFE0F',
      'q\u0303',
      'x\u0301\u200D\u0301y',
      'x\u0301\u0301y',
      'Acme\u0301\uFE0F',
      'Acme\u0301',
      'é\u200Cé',
    ];
    const rows = formatTable(
      names.map((name) => [name]),
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual([
      'q\u0303\\ufe0f',
      'q\u0303',
      'x\u0301\\u200d\\u0301y',
      'x\u0301\u0301y',
      'Acmé\\ufe0f',
      'Acmé',
      'é\\u200cé',
    ]);
    expect(rows[0]).not.toBe(rows[1]);
    expect(rows[2]).not.toBe(rows[3]);
    expect(rows[4]).not.toBe(rows[5]);
  });

  it('preserves keycaps, emoji and script shaping, non-ASCII selectors, and ASCII combining marks', () => {
    const names = [
      '1\uFE0F\u20E3',
      '#\uFE0F\u20E3',
      '👨\u200D👩\u200D👧',
      '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
      '\u2764\uFE0F',
      '\u845B\u{E0100}',
      'q\u0303',
    ];
    expect(
      formatTable(
        names.map((name) => [name]),
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual(names);
  });

  it('keeps visible variation sequences in profile names', () => {
    const names = [
      '1\uFE0F\u20E3',
      '#\uFE0F\u20E3',
      '*\uFE0F\u20E3',
      '\u00A9\uFE0F',
      '\u00AE\uFE0F',
      '\u2764\uFE0F',
      '\u2764\uFE0F\u200D\u{1F525}',
      '\u{1F3F3}\uFE0F\u200D\u{1F308}',
      '\u{1F441}\uFE0F\u200D\u{1F5E8}\uFE0F',
      '\u231A\uFE0E',
      '\u2B50\uFE0E',
      '\u231A\uFE0F',
      '\u26A1\uFE0F',
      '\u2B50\uFE0F',
      '\u845B\u{E0100}',
      '\u8C48\uFE00',
      '\u1820\u180B',
      '\u1820\u180F',
    ];
    expect(
      formatTable(
        names.map((name) => [name]),
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual(names);
  });

  it('escapes unsupported or redundant variation selectors in profile names', () => {
    const cases: [string, string][] = [
      ['Team1\uFE0F', 'Team1\\ufe0f'],
      ['Ops#\uFE0F', 'Ops#\\ufe0f'],
      ['*\uFE0F', '*\\ufe0f'],
      ['1\uFE0Fx', '1\\ufe0fx'],
      ['\u{1F600}\uFE0F', '\u{1F600}\\ufe0f'],
      ['\u{1F600}\uFE00', '\u{1F600}\\ufe00'],
      ['\u00A9\uFE0E', '\u00A9\\ufe0e'],
      ['1\uFE0E', '1\\ufe0e'],
      ['\u845B\uFE0F', '\u845B\\ufe0f'],
      ['\u845B\uFE03', '\u845B\\ufe03'],
      ['\u2269\uFE00', '\u2269\\ufe00'],
      ['Acme\uFE0F', 'Acme\\ufe0f'],
      ['q\u0303\uFE0F', 'q\u0303\\ufe0f'],
      ['\u845B\u0301\u{E0100}', '\u845B\u0301\\u{e0100}'],
      ['Team\u180B', 'Team\\u180b'],
      ['Team\u180F', 'Team\\u180f'],
      ['\u1820\u180B\u180B', '\u1820\u180B\\u180b'],
      ['\u1810\u180B', '\u1810\\u180b'],
      ['\u1820\u0301\u180B', '\u1820\u0301\\u180b'],
    ];
    expect(
      formatTable(
        cases.map(([name]) => [name]),
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual(cases.map(([, expected]) => expected));
  });

  it('distinguishes names with redundant selectors from their visible bases', () => {
    const names = ['Team1', 'Team1\uFE0F', 'Ops#', 'Ops#\uFE0F'];
    const rows = formatTable(
      names.map((name) => [name]),
      { preserveWhitespaceColumns: [0] },
    );
    expect(rows).toEqual(['Team1', 'Team1\\ufe0f', 'Ops#', 'Ops#\\ufe0f']);
    expect(new Set(rows).size).toBe(names.length);
  });

  it('keeps ASCII edge spaces and marks on a final visible character in profile names', () => {
    expect(
      formatTable(
        [
          ['  Acme  ', 'y'],
          ['Fam ❤\uFE0F', 'z'],
          ['Pra\u0301', 'w'],
        ],
        { preserveWhitespaceColumns: [0] },
      ),
    ).toEqual(['  Acme    y', 'Fam ❤\uFE0F    z', 'Prá       w']);
  });
});
