import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DATABASE_URL,
  isInMemorySqlitePath,
  resolveSqlitePath,
  sqliteUrlProblem,
} from './database-url.js';

const BASE_DIR = '/srv/yajob/apps/api';

describe('sqliteUrlProblem', () => {
  it.each([
    DEFAULT_DATABASE_URL,
    'file:../shared/yajob.db',
    'file:/data/yajob.db',
    'file::memory:',
  ])('accepts %s', (url) => {
    expect(sqliteUrlProblem(url)).toBeNull();
  });

  it.each([
    ['postgresql://localhost/yajob', /SQLite URL/],
    ['./yajob.db', /SQLite URL/],
    ['file:', /file path/],
    ['file:   ', /file path/],
    ['file:./yajob.db?connection_limit=1', /query parameters/],
  ])('rejects %s', (url, message) => {
    expect(sqliteUrlProblem(url)).toMatch(message);
  });
});

describe('resolveSqlitePath', () => {
  it('resolves a relative path against the base directory, not the working directory', () => {
    expect(resolveSqlitePath('file:./data/yajob.db', BASE_DIR)).toBe(
      join(BASE_DIR, 'data', 'yajob.db'),
    );
    expect(resolveSqlitePath('file:../yajob.db', BASE_DIR)).toBe(join(BASE_DIR, '..', 'yajob.db'));
  });

  it('keeps an absolute path', () => {
    expect(resolveSqlitePath('file:/data/yajob.db', BASE_DIR)).toBe('/data/yajob.db');
  });

  it('keeps the in-memory database', () => {
    const path = resolveSqlitePath('file::memory:', BASE_DIR);
    expect(path).toBe(':memory:');
    expect(isInMemorySqlitePath(path)).toBe(true);
  });

  it('throws on an invalid URL', () => {
    expect(() => resolveSqlitePath('file:x.db?mode=ro', BASE_DIR)).toThrow(
      /Invalid DATABASE_URL "file:x.db\?mode=ro": .*query parameters/,
    );
  });
});
