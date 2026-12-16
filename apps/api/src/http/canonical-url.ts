/** Canonical comparison key for job URLs; stored URLs remain unchanged. */
export function canonicalJobUrl(text: string): string | null {
  // eslint-disable-next-line no-control-regex -- Only the specified ASCII whitespace is trimmed.
  const value = text.replace(/^[\x09\x0a\x0d\x20]+|[\x09\x0a\x0d\x20]+$/g, '');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hash.startsWith('#/') && !url.hash.startsWith('#!')) url.hash = '';
  const segments = url.search
    .slice(1)
    .split('&')
    .filter((segment) => {
      const name = segment.split('=', 1)[0] ?? '';
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        /* Keep the raw name. */
      }
      return !decoded.toLowerCase().startsWith('utm_');
    });
  url.search = segments.join('&');
  if (url.pathname.length > 1 && url.pathname.endsWith('/'))
    url.pathname = url.pathname.slice(0, -1);
  return url.href;
}
