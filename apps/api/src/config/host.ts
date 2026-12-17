export function hostname(authority: string): string | null {
  try {
    if (/[\s/@?#\\]/.test(authority)) return null;
    const url = new URL(`http://${authority}`);
    return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

export function configuredHostname(host: string): string | null {
  return hostname(host.includes(':') ? `[${host}]` : host);
}

export function isWildcardHost(host: string): boolean {
  return host === '0.0.0.0' || host === '::' || host === '::ffff:0:0';
}

export function parseOrigin(value: string): URL | null {
  try {
    if (!/^https?:\/\/[^/?#@\\]+\/?$/i.test(value) || value.includes('*')) return null;
    const url = new URL(value);
    const host = hostname(url.host);
    if (!host || isWildcardHost(host) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}
