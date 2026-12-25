/**
 * Coolify fills `{{environment.NAME}}`-style references (team, project,
 * environment and server scopes) at deploy time. When the shared variable
 * does not exist, it leaves the reference as-is, and the raw text then
 * shows up in emails (e.g. as the sender name), URLs, and so on.
 *
 * Same rule as packages/api/src/common/env-references.ts.
 */
const UNRESOLVED_REFERENCE =
  /\{\{\s*(?:team|project|environment|server)\.[A-Za-z0-9_]+\s*\}\}/;

/**
 * Removes the variables whose value still holds an unresolved reference, so
 * the code falls back to its default value, or fails with a clear "missing
 * variable" error when the variable is required.
 *
 * Returns only the names removed, never the values.
 */
export function dropUnresolvedEnvReferences(env: NodeJS.ProcessEnv): string[] {
  const dropped = Object.keys(env).filter((name) => {
    const value = env[name];
    return value !== undefined && UNRESOLVED_REFERENCE.test(value);
  });
  for (const name of dropped) {
    delete env[name];
  }
  return dropped.sort();
}
