// `postinstall`: generate the Prisma client when the Prisma CLI is installed.
//
// The CLI is a devDependency, so a production install (`pnpm install --prod`) does not have it and
// does not need it: the generated client is compiled into `dist` by `pnpm build`, which a
// production image runs in its build stage. Only a missing CLI is skipped; when the CLI is present,
// a failing `prisma generate` still fails the install.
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
