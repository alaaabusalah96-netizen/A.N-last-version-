import 'dotenv/config';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { defaultUserRepository } from '../src/server/auth/userRepository.js';
import { closeAllExecutors } from '../src/server/db/index.js';

// Test-only: creates (idempotently) one login user for the browser smoke test.
// Refuses to run outside NODE_ENV=test. Never prints the password.
async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    console.error('[seed:e2e-user] REFUSED: only allowed with NODE_ENV=test');
    process.exitCode = 1;
    return;
  }
  const username = (process.env.E2E_USERNAME || '').trim().toLowerCase();
  const password = process.env.E2E_PASSWORD || '';
  if (!username || password.length < 12) {
    console.error('[seed:e2e-user] ERROR: E2E_USERNAME and E2E_PASSWORD (12+ chars) are required');
    process.exitCode = 1;
    return;
  }
  try {
    const existing = await defaultUserRepository.findByUsername(username);
    if (existing) {
      console.log(`[seed:e2e-user] OK: '${username}' already exists (role=${existing.role}). No changes made.`);
    } else {
      const created = await defaultUserRepository.createUser({
        username,
        passwordHash: await hashPassword(password),
        role: 'platform_admin',
      });
      console.log(`[seed:e2e-user] SUCCESS: created '${created.username}'.`);
    }
  } catch (err: unknown) {
    console.error(`[seed:e2e-user] FAILED: ${err instanceof Error ? err.message.replace(/password\s*[:=]\s*\S+/gi, 'password=[REDACTED]') : 'unknown error'}`);
    process.exitCode = 1;
  } finally {
    await closeAllExecutors();
  }
}
main();
