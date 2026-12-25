import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (true) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) {
      return startDir;
    }
    dir = parent;
  }
}

/**
 * The env files the API reads (ENV_FILE, else .env.local / .env.production,
 * else .env), from the current folder or the repo root. Variables already set
 * in the environment win over these files.
 */
export function resolveEnvFiles(): string[] {
  const explicit = process.env.ENV_FILE?.trim();
  if (explicit) {
    const envPath = isAbsolute(explicit)
      ? explicit
      : resolve(findRepoRoot(process.cwd()), explicit);
    return existsSync(envPath) ? [envPath] : [envPath];
  }

  const cwd = process.cwd();
  const repoRoot = findRepoRoot(cwd);
  const isProduction = process.env.NODE_ENV === 'production';
  const preferredName = isProduction ? '.env.production' : '.env.local';

  const candidates = [
    resolve(cwd, preferredName),
    resolve(repoRoot, preferredName),
    resolve(cwd, '.env'),
    resolve(repoRoot, '.env'),
  ];

  const preferred = candidates.slice(0, 2).filter(existsSync);
  if (preferred.length > 0) {
    return [...new Set(preferred)];
  }
  const fallback = candidates.slice(2).filter(existsSync);
  return [...new Set(fallback)];
}
