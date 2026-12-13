import { describe, expect, it } from 'vitest';

import { sanitizeTerminalUrl } from './list.command.js';

describe('sanitizeTerminalUrl', () => {
  it('strips ZWJ and ZWNJ from URLs so hidden joiners cannot spoof links', () => {
    expect(sanitizeTerminalUrl('https://example.com/jobs/eng\u200Dineer\u200C-role')).toBe(
      'https://example.com/jobs/engineer-role',
    );
    expect(sanitizeTerminalUrl('https://example.com/👨\u200D👩\u200D👧')).toBe(
      'https://example.com/👨👩👧',
    );
  });

  it('strips controls and format characters, collapses line breaks, and trims exposed spaces', () => {
    expect(
      sanitizeTerminalUrl(
        '\u200D  https://example.com/jobs/\u001b]8;;https://evil.test\u0007\u202e\u00ad\u200c\va\u2028b  \u200C',
      ),
    ).toBe('https://example.com/jobs/]8;;https://evil.test a b');
  });

  it('keeps clean URLs intact', () => {
    expect(sanitizeTerminalUrl('https://www.getonbrd.com/jobs/practica-frontend?page=1#top')).toBe(
      'https://www.getonbrd.com/jobs/practica-frontend?page=1#top',
    );
  });
});
