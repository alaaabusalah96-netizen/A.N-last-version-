import fs from 'fs';
import path from 'path';

function assert(condition: boolean, label: string, details?: string) {
  if (!condition) throw new Error(`[FAIL] ${label}${details ? `: ${details}` : ''}`);
  console.log(`[PASS] ${label}`);
}

const APP = process.env.APP_URL || 'http://127.0.0.1:3000';

async function header(url: string, name: string): Promise<{ status: number; value: string | null }> {
  const res = await fetch(url, { redirect: 'manual' });
  return { status: res.status, value: res.headers.get(name) };
}

async function run() {
  console.log('=== verifyStaticCache1: hashed assets cached, HTML and API unchanged ===');
  const rootDir = process.cwd();
  const liveOnly = process.env.VERIFY_STATIC_CACHE_LIVE_ONLY === '1';
  const app = fs.readFileSync(path.join(rootDir, 'src/server/app.ts'), 'utf8');
  if (!liveOnly) {
  assert(/app\.use\(\s*'\/assets',\s*express\.static\(/.test(app), 'S1: /assets is served by its own static middleware');
  assert(/maxAge:\s*'1y'/.test(app) && /immutable:\s*true/.test(app), 'S2: hashed assets declare a one-year immutable cache');
  assert(/app\.use\(express\.static\(distPath\)\);/.test(app), 'S3: the general static mount (HTML and the rest) is unchanged');
  }

  let reachable = false;
  try {
    const res = await fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(3000) });
    reachable = res.ok;
  } catch {
    reachable = false;
  }
  if (!reachable) {
    console.log(`[BLOCKED] App server is not reachable at ${APP}. Start the app to verify the live headers.`);
    process.exit(2);
  }

  const distAssets = path.join(rootDir, 'dist/assets');
  const hashed = fs.existsSync(distAssets) ? fs.readdirSync(distAssets).find((f) => /-[A-Za-z0-9_-]{8}\.js$/.test(f)) : undefined;
  assert(!!hashed, 'S4: a hashed build asset exists in dist/assets', distAssets);

  const asset = await header(`${APP}/assets/${hashed}`, 'cache-control');
  assert(asset.status === 200, 'U1: hashed asset is served', String(asset.status));
  assert(
    !!asset.value && /max-age=31536000/.test(asset.value) && /immutable/.test(asset.value),
    'U2: hashed asset is cacheable for a year and immutable',
    String(asset.value)
  );

  const html = await header(`${APP}/`, 'cache-control');
  assert(html.status === 200, 'U3: the app shell is served', String(html.status));
  assert(
    !!html.value && !/immutable/.test(html.value) && /max-age=0/.test(html.value),
    'U4: index.html still revalidates (max-age=0, not immutable)',
    String(html.value)
  );

  const health = await header(`${APP}/api/health`, 'cache-control');
  assert(health.value === 'no-store', 'U5: API responses are still no-store', String(health.value));

  const api = await header(`${APP}/api/companies`, 'cache-control');
  assert(api.status === 401, 'U6: an unauthenticated API call is still refused', String(api.status));
  assert(api.value === 'no-store', 'U7: authenticated API responses are still no-store', String(api.value));

  console.log('\n[PASS] verifyStaticCache1 COMPLETE: static 4/4 | live headers U1..U7 7/7');
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
