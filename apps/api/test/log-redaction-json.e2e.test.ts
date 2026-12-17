import { describe, it } from 'vitest';

import { verifyCredentialLogRedaction } from './log-redaction.js';

describe('Log redaction (JSON)', () => {
  it('never writes credentials to JSON logs for 200, 401, and 500 responses', async () => {
    await verifyCredentialLogRedaction('production');
  });
});
