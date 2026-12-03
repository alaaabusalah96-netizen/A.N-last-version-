import fs from 'fs';
import { check, summary } from './lib/testkit.js';

/**
 * PWA installability: Chromium only promotes a web app for installation when the manifest names a
 * 192x192 and a 512x512 icon that actually exist. An SVG with sizes "any" is a valid favicon but not
 * an installable app icon, so the manifest must carry both raster sizes and the files must be served.
 */
const MANIFEST = 'public/manifest.webmanifest';
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as {
  name?: string;
  short_name?: string;
  start_url?: string;
  display?: string;
  prefer_related_applications?: boolean;
  icons?: { src: string; sizes: string; type: string; purpose?: string }[];
};

check('PI manifest has a name', Boolean(manifest.name || manifest.short_name), 'no name or short_name');
check('PI manifest has a start_url', Boolean(manifest.start_url), 'no start_url');
check('PI manifest has a display mode', Boolean(manifest.display), 'no display');
check('PI manifest does not prefer related applications', manifest.prefer_related_applications !== true, 'prefer_related_applications is true');

const icons = manifest.icons ?? [];
check('PI manifest declares icons', icons.length > 0, 'icons array is empty or missing');

const need = ['192x192', '512x512'];
for (const size of need) {
  const icon = icons.find((i) => (i.sizes || '').split(/\s+/).includes(size));
  check(`PI manifest has a ${size} icon`, Boolean(icon), `no icon with sizes="${size}" (have: ${icons.map((i) => i.sizes).join(', ')})`);
  if (!icon) continue;
  check(`PI ${size} icon is a PNG`, (icon.type || '') === 'image/png', `type is "${icon.type}"`);
  const file = icon.src.replace(/^\//, 'public/');
  check(`PI ${size} icon file exists on disk`, fs.existsSync(file), `${file} is missing`);
}

check('PI index.html links the manifest', /rel="manifest"/.test(fs.readFileSync('index.html', 'utf8')), 'index.html has no manifest link');

process.exit(summary().exitCode);
