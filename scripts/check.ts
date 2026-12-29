/** What `npm run check` runs, in this order. It stops at the first that fails. */
import { spawnSync } from 'node:child_process';

const CHECKS = [
  'biome ci',
  'oxlint web',
  'tsc',
  'tsc -b web',
  'node --test "test/**/*.test.ts"',
  'vitest run --root web --coverage',
  'npm run build',
];

for (const check of CHECKS) {
  // npm puts the packages' own programs on the path.
  const { status } = spawnSync(check, { shell: true, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
