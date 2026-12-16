import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Env } from '../config/env.js';

function hostname(authority: string): string | null {
  try {
    if (/[\s/@?#\\]/.test(authority)) return null;
    const url = new URL(`http://${authority}`);
    return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}
function configuredHostname(host: string): string | null {
  return hostname(host.includes(':') ? `[${host}]` : host);
}

@Injectable()
export class RequestGuard implements NestMiddleware {
  private readonly allowed: Set<string>;
  constructor(config: ConfigService<Env, true>) {
    const host = config.get('HOST', { infer: true });
    this.allowed = new Set(['localhost', '127.0.0.1', '::1']);
    for (const item of [...config.get('ALLOWED_HOSTS', { infer: true }), host]) {
      const name = configuredHostname(item);
      if (name && name !== '0.0.0.0' && name !== '::') this.allowed.add(name);
    }
  }
  use(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const host = req.headers.host && hostname(req.headers.host);
    let originHost: string | null = null;
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      try {
        const parsed = new URL(origin);
        if (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          !parsed.username &&
          !parsed.password &&
          parsed.pathname === '/' &&
          !parsed.search &&
          !parsed.hash
        )
          originHost = hostname(parsed.host);
      } catch {
        /* Invalid origins are forbidden. */
      }
    }
    const reject = (status: number, code: string, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ defined: false, code, status, message }));
    };
    if (
      !host ||
      !this.allowed.has(host) ||
      (origin !== undefined && (!originHost || !this.allowed.has(originHost)))
    ) {
      reject(403, 'FORBIDDEN', 'Forbidden');
      return;
    }
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '') &&
      !/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')
    ) {
      reject(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported Media Type');
      return;
    }
    next();
  }
}
