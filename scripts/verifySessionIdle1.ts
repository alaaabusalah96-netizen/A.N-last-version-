import 'dotenv/config';
import fs from 'fs';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultSessionStore } from '../src/server/auth/sessionStore.js';
import { defaultUserAdminService } from '../src/server/identity/userAdminService.js';

// AN-SESSION-IDLE-1: idle timeout from last_seen_at, throttled refresh, reset revokes sessions, API responses are no-store.
async function main() {
  console.log('=== VERIFYING AN-SESSION-IDLE-1 ===');
  const app = fs.readFileSync('src/server/app.ts', 'utf8');
  await check('I0: app.ts sets Cache-Control no-store on /api', /app\.use\('\/api',[\s\S]{0,200}Cache-Control',\s*'no-store'/.test(app));
  await check('I0b: verifySessionIdle1.ts is registered in runFoundationBattery.ts and package.json',
    fs.readFileSync('scripts/runFoundationBattery.ts', 'utf8').includes('verifySessionIdle1.ts') && fs.readFileSync('package.json', 'utf8').includes('verifySessionIdle1.ts'));
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Session tests are BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const owner = new pg.Client(buildPgConfig(process.env.MIGRATION_DATABASE_URL || dbUrl, process.env));
  await owner.connect();
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const users = new UserRepository();
  const admin = await users.createUser({ username: `sess_pa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any });
  const u = await users.createUser({ username: `sess_u_${sfx}`, passwordHash: 'dummy_hash', role: 'user' as any });
  const mk = async (userId: string) => (await defaultSessionStore.createSession(userId)).id;
  const age = (token: string, seconds: number) =>
    owner.query(`UPDATE user_sessions SET last_seen_at = NOW() - ($2 || ' seconds')::interval WHERE token_hash = encode(sha256($1::bytea), 'hex')`, [token, String(seconds)]);
  const seen = async (token: string) => Number((await owner.query(`SELECT EXTRACT(EPOCH FROM (NOW() - last_seen_at)) AS s FROM user_sessions WHERE token_hash = encode(sha256($1::bytea), 'hex')`, [token])).rows[0].s);
  try {
    delete process.env.SESSION_IDLE_MINUTES;
    const t1 = await mk(u.id);
    await check('I1: a fresh session is valid', !!(await defaultSessionStore.getSession(t1)));
    await age(t1, 61 * 60);
    await check('I2: idle for 61 minutes (default 60) is refused', (await defaultSessionStore.getSession(t1)) === null);
    const t2 = await mk(u.id);
    await age(t2, 30 * 60);
    const ok2 = !!(await defaultSessionStore.getSession(t2));
    await check('I3: idle for 30 minutes is still valid and last_seen_at is refreshed', ok2 && (await seen(t2)) < 5, `age after=${await seen(t2)}s`);
    const t3 = await mk(u.id);
    await age(t3, 10);
    await defaultSessionStore.getSession(t3);
    const s3 = await seen(t3);
    await check('I4: a request within a minute of the last refresh does not write (throttled)', s3 >= 9, `age=${s3}s`);
    process.env.SESSION_IDLE_MINUTES = '30';
    const t4 = await mk(u.id);
    await age(t4, 31 * 60);
    await check('I5: SESSION_IDLE_MINUTES=30 refuses 31 minutes idle', (await defaultSessionStore.getSession(t4)) === null);
    process.env.SESSION_IDLE_MINUTES = '0';
    const t5 = await mk(u.id);
    await age(t5, 5 * 3600);
    await check('I6: SESSION_IDLE_MINUTES=0 disables the idle timeout (absolute TTL still applies)', !!(await defaultSessionStore.getSession(t5)));
    delete process.env.SESSION_IDLE_MINUTES;
    const a = await mk(u.id); const b = await mk(u.id);
    const actor: any = { id: admin.id, role: 'platform_admin', username: admin.username };
    await defaultUserAdminService.resetPassword(actor, u.id, 'new_dummy_hash');
    await check('I7: resetPassword revokes every open session of that user', (await defaultSessionStore.getSession(a)) === null && (await defaultSessionStore.getSession(b)) === null);
    const other = await mk(admin.id);
    await check('I8: other users sessions are untouched by the reset', !!(await defaultSessionStore.getSession(other)));
  } finally {
    await owner.end();
    await closeAllExecutors();
  }
  const { exitCode } = summary();
  process.exit(exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
