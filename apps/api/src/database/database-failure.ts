/** Classifies database failures as retryable (transient), fatal (persistent), or other (unrecognized). */
export function classifyDatabaseFailure(error: unknown): 'retryable' | 'fatal' | 'other' {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  let transient = false;
  let explicitFatal = false;
  let genericFatal = false;
  let retryable = false;
  while (pending.length > 0 && seen.size < 20) {
    const current = pending.pop();
    if (current === null || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const value of [
      record.code,
      record.originalCode,
      record.message,
      record.originalMessage,
    ]) {
      if (typeof value !== 'string') continue;
      const remaining = value.replace(/\bSQLITE_READONLY_RECOVERY\b/gi, () => {
        transient = true;
        return '';
      });
      // SQLITE_CANTOPEN is intentionally treated as fatal.
      if (/\bSQLITE_(FULL|IOERR|READONLY|CORRUPT|CANTOPEN|NOTADB)\w*/i.test(remaining))
        explicitFatal = true;
      if (/database or disk is full/i.test(value)) explicitFatal = true;
      if (/database is readonly|disk I\/O error|attempt to write a readonly database/i.test(value))
        genericFatal = true;
      if (
        /^(P1008|P2028|P2034)$|SQLITE_(BUSY|LOCKED)|database (?:is locked|table is locked)/i.test(
          value,
        )
      )
        retryable = true;
    }
    if (record.kind === 'SocketTimeout') retryable = true;
    if (typeof record.extendedCode === 'number') {
      const code = record.extendedCode & 255;
      if (record.extendedCode === 264) {
        transient = true;
      } else if ([5, 6].includes(code)) {
        retryable = true;
      } else if ([8, 10, 11, 13, 14, 26].includes(code)) explicitFatal = true;
    }
    pending.push(record.cause, record.meta, record.driverAdapterError);
  }
  if (explicitFatal) return 'fatal';
  if (transient) return 'retryable';
  if (genericFatal) return 'fatal';
  return retryable ? 'retryable' : 'other';
}

/** A transient database failure surfaced without retrying the operation. */
export class DatabaseBusyError extends Error {
  override readonly name = 'DatabaseBusyError';

  constructor(cause: unknown) {
    super('The database is busy.', { cause });
  }
}
