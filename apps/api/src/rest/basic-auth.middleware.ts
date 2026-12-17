import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { API_BASE_PATH } from '@yajob/shared';

import type { Env } from '../config/env.js';

const PUBLIC_PATHS = new Set([`${API_BASE_PATH}/health`, `${API_BASE_PATH}/openapi.json`]);
const PUBLIC_METHODS = new Set(['GET', 'HEAD']);
const BASIC_HEADER = /^basic +([A-Za-z0-9+/]+={0,2})$/i;
const WWW_AUTHENTICATE = 'Basic realm="YaJob", charset="UTF-8"';
const UNAUTHORIZED_BODY = JSON.stringify({
  defined: false,
  code: 'UNAUTHORIZED',
  status: 401,
  message: 'Unauthorized',
});

type HttpRequest = IncomingMessage & { readonly originalUrl?: string };

function sha256(bytes: Uint8Array): Buffer {
  return createHash('sha256').update(bytes).digest();
}

function decodeBasicCredentials(header: string | undefined): Buffer | null {
  if (header === undefined) return null;
  const match = BASIC_HEADER.exec(header);
  const token = match?.[1];
  if (token === undefined || token.length % 4 !== 0) return null;
  const decoded = Buffer.from(token, 'base64');
  // Reject non-canonical base64 (invalid padding or non-zero trailing bits).
  if (decoded.toString('base64') !== token) return null;
  return decoded;
}

@Injectable()
export class BasicAuthMiddleware implements NestMiddleware {
  private readonly expectedDigest: Buffer | null;

  constructor(config: ConfigService<Env, true>) {
    const username = config.get('AUTH_USERNAME', { infer: true });
    const password = config.get('AUTH_PASSWORD', { infer: true });
    this.expectedDigest =
      username !== undefined && password !== undefined
        ? sha256(Buffer.from(`${username}:${password}`, 'utf8'))
        : null;
  }

  use(req: HttpRequest, res: ServerResponse, next: () => void): void {
    if (this.expectedDigest === null) {
      next();
      return;
    }

    const rawUrl = req.originalUrl ?? req.url ?? '';
    const queryIndex = rawUrl.indexOf('?');
    const path = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
    if (PUBLIC_METHODS.has(req.method ?? '') && PUBLIC_PATHS.has(path)) {
      next();
      return;
    }

    const decoded = decodeBasicCredentials(req.headers.authorization);
    if (decoded !== null && timingSafeEqual(sha256(decoded), this.expectedDigest)) {
      next();
      return;
    }

    res.writeHead(401, {
      'content-type': 'application/json',
      'www-authenticate': WWW_AUTHENTICATE,
    });
    res.end(UNAUTHORIZED_BODY);
  }
}
