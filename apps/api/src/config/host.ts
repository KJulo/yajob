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

/**
 * Returns whether `host` (with or without IPv6 brackets) is a loopback address: `127.0.0.0/8`,
 * `::1`, IPv4-mapped `127.0.0.0/8`, or the name `localhost`.
 */
export function isLoopbackHost(host: string): boolean {
  const bare =
    host.startsWith('[') && host.endsWith(']') && host.includes(':') ? host.slice(1, -1) : host;
  const normalized = configuredHostname(bare);
  if (!normalized) return false;
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized) ||
    /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(normalized)
  );
}

export interface ExposureConfig {
  readonly HOST: string;
  readonly PUBLISH_ADDRESS?: string | undefined;
  readonly AUTH_USERNAME?: string | undefined;
  readonly AUTH_PASSWORD?: string | undefined;
}

/**
 * Returns whether the API is exposed beyond loopback with no authentication configured.
 * `PUBLISH_ADDRESS` takes precedence over `HOST` when set (for Docker port publishing).
 */
export function shouldWarnUnauthenticatedExposure(env: ExposureConfig): boolean {
  if (env.AUTH_USERNAME !== undefined && env.AUTH_PASSWORD !== undefined) return false;
  return !isLoopbackHost(env.PUBLISH_ADDRESS ?? env.HOST);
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
