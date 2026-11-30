import fs from 'node:fs';
import path from 'node:path';

const ENV_KEYS = ['APP_COMMIT_SHA', 'GIT_COMMIT', 'COMMIT_SHA', 'SOURCE_COMMIT', 'GITHUB_SHA', 'RENDER_GIT_COMMIT', 'VERCEL_GIT_COMMIT_SHA', 'K_REVISION_COMMIT'];

export interface BuildInfo {
  commit: string | null;
  commitSource: 'env' | 'git' | 'unknown';
}

const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** Resolve the running build's commit: an env var set by the host wins, then the checkout's .git, else unknown. */
export function resolveBuildInfo(
  env: Record<string, string | undefined> = process.env,
  readFile: (p: string) => string | null = (p) => {
    try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
  },
  root: string = process.cwd()
): BuildInfo {
  for (const k of ENV_KEYS) {
    const v = (env[k] || '').trim();
    if (SHA_RE.test(v)) return { commit: v.toLowerCase(), commitSource: 'env' };
  }
  const head = readFile(path.join(root, '.git', 'HEAD'))?.trim();
  if (head) {
    if (SHA_RE.test(head)) return { commit: head.toLowerCase(), commitSource: 'git' };
    const m = /^ref:\s*(.+)$/.exec(head);
    if (m && !m[1].includes('..')) {
      const ref = readFile(path.join(root, '.git', m[1].trim()))?.trim();
      if (ref && SHA_RE.test(ref)) return { commit: ref.toLowerCase(), commitSource: 'git' };
      const packed = readFile(path.join(root, '.git', 'packed-refs'));
      const line = packed?.split('\n').find((l) => l.endsWith(' ' + m[1].trim()));
      const sha = line?.split(' ')[0];
      if (sha && SHA_RE.test(sha)) return { commit: sha.toLowerCase(), commitSource: 'git' };
    }
  }
  return { commit: null, commitSource: 'unknown' };
}

const STARTED_AT = new Date().toISOString();
let cached: BuildInfo | null = null;

export function getBuildInfo(): BuildInfo & { startedAt: string } {
  if (!cached) cached = resolveBuildInfo();
  return { ...cached, startedAt: STARTED_AT };
}
