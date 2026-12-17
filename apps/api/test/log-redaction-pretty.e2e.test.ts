import { describe, it } from 'vitest';

import { verifyCredentialLogRedaction } from './log-redaction.js';

describe('Log redaction (development pretty)', () => {
  it('never writes credentials to pretty logs for 200, 401, and 500 responses', async () => {
    await verifyCredentialLogRedaction('development');
  });
});
