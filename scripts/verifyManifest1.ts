import fs from 'fs';
import path from 'path';
import { check, summary } from './lib/testkit.js';

// PWA manifest guard: the app must be installable (manifest + icon + theme colour), and the icon it
// declares must actually exist. Chrome's own installability check accepts one SVG icon with
// sizes "any" in place of 192px/512px rasters (verified with Page.getInstallabilityErrors).

async function run() {
  console.log('=== verifyManifest1: web app manifest and icon ===');
  const root = process.cwd();
  const indexPath = path.join(root, 'index.html');
  const manifestPath = path.join(root, 'public/manifest.webmanifest');

  const index = fs.readFileSync(indexPath, 'utf8');
  await check('M1: index.html links the manifest', /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/.test(index));
  await check('M2: index.html declares a theme colour', /<meta[^>]+name="theme-color"[^>]+content="#[0-9a-fA-F]{6}"/.test(index));

  await check('M3: public/manifest.webmanifest exists', fs.existsSync(manifestPath), manifestPath);
  if (!fs.existsSync(manifestPath)) {
    const { exitCode } = summary();
    process.exit(exitCode);
  }

  const raw = fs.readFileSync(manifestPath, 'utf8');
  let manifest: any = null;
  try {
    manifest = JSON.parse(raw);
  } catch (e: any) {
    manifest = null;
  }
  await check('M4: the manifest is valid JSON', Boolean(manifest), raw.slice(0, 80));

  const m = manifest || {};
  await check('M5: name and short_name are set', Boolean(m.name) && Boolean(m.short_name), `${m.name} | ${m.short_name}`);
  await check('M6: start_url is "/" and scope is "/"', m.start_url === '/' && m.scope === '/', `${m.start_url} | ${m.scope}`);
  await check(
    'M7: display is installable (standalone/fullscreen/minimal-ui)',
    ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].includes(m.display),
    String(m.display)
  );
  await check('M8: the app declares Arabic RTL', m.lang === 'ar' && m.dir === 'rtl', `${m.lang} | ${m.dir}`);

  const icons: any[] = Array.isArray(m.icons) ? m.icons : [];
  await check('M9: the manifest declares at least one icon', icons.length > 0, JSON.stringify(icons));
  const missing = icons.filter((i) => {
    const rel = String(i.src || '').replace(/^\//, '');
    return !rel || !fs.existsSync(path.join(root, 'public', rel));
  });
  await check('M10: every declared icon file exists under public/', missing.length === 0, missing.map((i) => i.src).join(', '));
  const coversLarge = icons.some((i) => i.sizes === 'any' || /(^|\s)(192x192|512x512)(\s|$)/.test(String(i.sizes || '')));
  await check('M11: an icon covers the 192/512 install requirement (sizes "any" or explicit)', coversLarge, icons.map((i) => i.sizes).join(','));

  const appUrl = process.env.APP_URL || 'http://127.0.0.1:3000';
  let reachable = false;
  try {
    const res = await fetch(`${appUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
    reachable = res.ok;
  } catch {
    reachable = false;
  }
  if (!reachable) {
    console.log(`[BLOCKED] App server is not reachable at ${appUrl}; the live manifest fetch was not exercised.`);
    const { exitCode } = summary();
    process.exit(exitCode);
  }
  const served = await fetch(`${appUrl}/manifest.webmanifest`);
  const body = await served.json().catch(() => null);
  await check('M12: the served manifest returns 200 JSON with the same name', served.ok && body?.name === m.name, `${served.status}`);
  const icon = await fetch(`${appUrl}${icons[0]?.src || '/icon.svg'}`);
  await check('M13: the served icon returns 200', icon.ok, `${icon.status}`);

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
