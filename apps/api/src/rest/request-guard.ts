import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Env } from '../config/env.js';

import { configuredHostname, hostname, isWildcardHost, parseOrigin } from '../config/host.js';

@Injectable()
export class RequestGuard implements NestMiddleware {
  private readonly allowed: Set<string>;
  private readonly allowedOrigins: Set<string>;
  constructor(config: ConfigService<Env, true>) {
    const host = config.get('HOST', { infer: true });
    this.allowedOrigins = new Set(config.get('ALLOWED_ORIGINS', { infer: true }));
    this.allowed = new Set(['localhost', '127.0.0.1', '::1']);
    for (const item of [...config.get('ALLOWED_HOSTS', { infer: true }), host]) {
      const name = configuredHostname(item);
      if (name && !isWildcardHost(name)) this.allowed.add(name);
    }
  }
  use(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const host = req.headers.host && hostname(req.headers.host);
    const origin = req.headers.origin;
    const parsedOrigin = origin === undefined ? null : parseOrigin(origin);
    let sameHost = false;
    if (parsedOrigin && req.headers.host && host) {
      try {
        sameHost =
          parsedOrigin.host === new URL(`${parsedOrigin.protocol}//${req.headers.host}`).host;
      } catch {
        // Invalid Host headers are rejected below.
      }
    }
    const reject = (status: number, code: string, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ defined: false, code, status, message }));
    };
    if (
      !host ||
      !this.allowed.has(host) ||
      (origin !== undefined &&
        (!parsedOrigin || (!sameHost && !this.allowedOrigins.has(parsedOrigin.origin))))
    ) {
      reject(403, 'FORBIDDEN', 'Forbidden');
      return;
    }
    const method = req.method ?? '';
    const contentLength = req.headers['content-length'];
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      (contentLength !== undefined && contentLength.trim() !== '0');
    const requiresJson =
      ['POST', 'PUT', 'PATCH'].includes(method) || (method === 'DELETE' && hasBody);
    if (requiresJson && !/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
      reject(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported Media Type');
      return;
    }
    next();
  }
}
