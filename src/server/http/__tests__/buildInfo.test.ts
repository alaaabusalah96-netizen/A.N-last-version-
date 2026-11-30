import { describe, it, expect } from 'vitest';
import { resolveBuildInfo } from '../buildInfo.js';

const SHA = '570164d68ac6ce7431a24240c92fdcf55801e235';
describe('resolveBuildInfo', () => {
  it('prefers a host env commit', () => {
    expect(resolveBuildInfo({ GIT_COMMIT: SHA }, () => null)).toEqual({ commit: SHA, commitSource: 'env' });
  });
  it('reads a branch ref from .git', () => {
    const files: Record<string, string> = { '/r/.git/HEAD': 'ref: refs/heads/main\n', '/r/.git/refs/heads/main': SHA + '\n' };
    expect(resolveBuildInfo({}, (p) => files[p] ?? null, '/r')).toEqual({ commit: SHA, commitSource: 'git' });
  });
  it('reads packed-refs when the loose ref is missing', () => {
    const files: Record<string, string> = { '/r/.git/HEAD': 'ref: refs/heads/main\n', '/r/.git/packed-refs': `# pack\n${SHA} refs/heads/main\n` };
    expect(resolveBuildInfo({}, (p) => files[p] ?? null, '/r').commit).toBe(SHA);
  });
  it('reports unknown honestly and ignores a non-hex env value', () => {
    expect(resolveBuildInfo({ GIT_COMMIT: 'not a sha' }, () => null)).toEqual({ commit: null, commitSource: 'unknown' });
  });
});
