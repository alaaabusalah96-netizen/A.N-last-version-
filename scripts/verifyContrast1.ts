import fs from 'fs';
import path from 'path';
import { check, summary } from './lib/testkit.js';

// Contrast guard for the dark theme: the app renders on slate-950/900/800 surfaces, so any text
// colour darker than slate-400 drops below the WCAG AA 4.5:1 body-text ratio. slate-500 (3.75:1)
// and slate-600 (2.36:1) on slate-900 were the two offenders; this check fails if either returns.

const SURFACES = {
  'slate-950': '#020617',
  'slate-900': '#0f172a',
  'slate-800': '#1e293b',
} as const;

const COLORS = {
  'slate-600': '#475569',
  'slate-500': '#64748b',
  'slate-400': '#94a3b8',
} as const;

function luminance(hex: string): number {
  const parts = hex.replace('#', '').match(/../g) || [];
  const [r, g, b] = parts.map((x) => {
    const c = parseInt(x, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      walk(full, out);
    } else if (/\.(tsx|ts|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function occurrences(files: string[], needle: string): Array<{ file: string; line: number }> {
  const hits: Array<{ file: string; line: number }> = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, index) => {
      if (text.includes(needle)) hits.push({ file: path.relative(process.cwd(), file), line: index + 1 });
    });
  }
  return hits;
}

async function run() {
  console.log('=== verifyContrast1: dark-theme text contrast (WCAG AA 4.5:1) ===');
  const root = process.cwd();
  const srcFiles = walk(path.join(root, 'src'));

  const slate500 = occurrences(srcFiles, 'text-slate-500');
  await check(
    'A1: no text-slate-500 left in src (3.75:1 on slate-900, below AA)',
    slate500.length === 0,
    slate500.slice(0, 5).map((h) => `${h.file}:${h.line}`).join(', ')
  );

  const slate600 = occurrences(srcFiles, 'text-slate-600');
  await check(
    'A2: no text-slate-600 left in src (2.36:1 on slate-900, below AA)',
    slate600.length === 0,
    slate600.slice(0, 5).map((h) => `${h.file}:${h.line}`).join(', ')
  );

  for (const [surfaceName, surfaceHex] of Object.entries(SURFACES)) {
    const value = ratio(COLORS['slate-400'], surfaceHex);
    await check(
      `A3: slate-400 text on ${surfaceName} is ${value.toFixed(2)}:1 (>= 4.5)`,
      value >= 4.5,
      value.toFixed(2)
    );
  }

  const oldOnCard = ratio(COLORS['slate-500'], SURFACES['slate-900']);
  const oldOnCard600 = ratio(COLORS['slate-600'], SURFACES['slate-900']);
  await check(
    'A4: the two removed colours really do fail on the card surface (documents the defect)',
    oldOnCard < 4.5 && oldOnCard600 < 4.5,
    `slate-500=${oldOnCard.toFixed(2)} slate-600=${oldOnCard600.toFixed(2)}`
  );

  const lightSurfaces = [
    ...occurrences(srcFiles, 'bg-white'),
    ...occurrences(srcFiles, 'bg-slate-50'),
    ...occurrences(srcFiles, 'bg-slate-100'),
  ];
  await check(
    'A5: the app has no light surface, so light-on-dark is the only correct direction',
    lightSurfaces.length === 0,
    lightSurfaces.slice(0, 5).map((h) => `${h.file}:${h.line}`).join(', ')
  );

  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  await check(
    'A6: the shell still paints a dark page background (bg-slate-950)',
    /bg-slate-950/.test(appSource)
  );

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
