import { isSecretPath, normalizePath } from '@quantz/shared';

const SECRET_DIR_RE = /(^|\/)(secrets?|credentials|private[-_]?keys?|\.aws|\.ssh)(\/|$)/i;

/**
 * Stricter secret-path check used by the agent and indexer: in addition to shared filename
 * patterns, anything inside a directory named secret/secrets/credentials is treated as secret.
 */
export function isSecretLike(path: string): boolean {
  const p = normalizePath(path);
  if (isSecretPath(p)) return true;
  return SECRET_DIR_RE.test(p);
}
