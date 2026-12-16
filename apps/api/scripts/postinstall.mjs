// `postinstall`: generate the Prisma client when the Prisma CLI is installed.
//
// Prisma is a production dependency; generating the client during a production install is fine
// when the schema and source are available. Only a missing CLI is skipped; when present, a failing
// `prisma generate` still fails the install. The Docker deployment skips lifecycle scripts because
// it copies the already-built client instead.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const apiRoot = join(import.meta.dirname, '..');
const binDir = join(apiRoot, 'node_modules', '.bin');
const isWindows = process.platform === 'win32';
const prismaBin = join(binDir, isWindows ? 'prisma.cmd' : 'prisma');

if (!existsSync(prismaBin)) {
  process.stdout.write(
    'Prisma CLI not installed (production install): skipping prisma generate.\n',
  );
} else {
  const result = spawnSync(prismaBin, ['generate'], {
    cwd: apiRoot,
    stdio: 'inherit',
    // Windows can only spawn the `.cmd` shim through a shell.
    shell: isWindows,
  });
  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
}
