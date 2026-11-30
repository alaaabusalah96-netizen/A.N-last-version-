import pg from 'pg';
import { buildPgConfig } from '../../src/server/db/connection.js';

/** Test-only owner read for platform audit events, never available on remote databases. */
export async function queryPlatformAuditForTest<T extends pg.QueryResultRow = any>(sql: string, params: any[] = []): Promise<pg.QueryResult<T>> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Platform audit verification requires a loopback MIGRATION_DATABASE_URL');
  }
  const client = new pg.Client(buildPgConfig(url, process.env));
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const result = await client.query<T>(sql, params);
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end();
  }
}
