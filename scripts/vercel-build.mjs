import { spawnSync } from 'node:child_process';
/**
 * Production build on Vercel: the database is updated before the new version goes online. If a
 * migration fails, the build fails too and the current version stays in place.
 */
const run = (command, args) => {
  const { status } = spawnSync(command, args, { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};
if (process.env.VERCEL_ENV === 'production') run('node', ['scripts/migrate-postgres.mjs']);
run('npx', ['next', 'build']);
