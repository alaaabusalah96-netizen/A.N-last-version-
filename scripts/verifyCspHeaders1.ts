// Verifies the security headers the app actually sets in production vs development.
// No database needed: it mounts the real middleware on a bare express app.
import express from 'express';
import type { AddressInfo } from 'net';
import { applySecurityMiddleware } from '../src/server/http/securityMiddleware.js';

function assert(condition: boolean, label: string, details?: string) {
  if (!condition) throw new Error(`[FAIL] ${label}${details ? `: ${details}` : ''}`);
  console.log(`[PASS] ${label}`);
}

async function headersFor(nodeEnv: string): Promise<Record<string, string>> {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  const app = express();
  applySecurityMiddleware(app);
  app.get('/', (_req, res) => res.send('ok'));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/`);
  const out: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  await new Promise((r) => server.close(r));
  process.env.NODE_ENV = prev;
  return out;
}

async function run() {
  console.log('=== verifyCspHeaders1: production CSP and baseline headers ===');

  const prod = await headersFor('production');
  const csp = prod['content-security-policy'] || '';
  assert(csp.length > 0, 'S1: production sets a Content-Security-Policy header');
  assert(/default-src 'self'/.test(csp), 'S2: CSP restricts default-src to self', csp);
  assert(/script-src 'self'/.test(csp), 'S3: CSP allows scripts only from self', csp);
  assert(/object-src 'none'/.test(csp), 'S4: CSP blocks object embeds', csp);
  assert(/base-uri 'self'/.test(csp), 'S5: CSP constrains base-uri', csp);
  assert(
    /frame-ancestors 'self' https:\/\/aistudio\.google\.com/.test(csp),
    'S6: frame-ancestors allows self and the AI Studio preview host',
    csp
  );
  assert(/form-action 'self'/.test(csp), 'S7: CSP constrains form-action', csp);
  assert(prod['x-content-type-options'] === 'nosniff', 'S8: nosniff is set', String(prod['x-content-type-options']));
  assert(
    /max-age=31536000/.test(prod['strict-transport-security'] || ''),
    'S9: HSTS is set',
    String(prod['strict-transport-security'])
  );
  assert(prod['referrer-policy'] === 'no-referrer', 'S10: referrer policy is no-referrer', String(prod['referrer-policy']));

  const dev = await headersFor('development');
  // S11 updated with the security batch: development must still carry NO restrictive CSP (Vite dev needs
  // its inline scripts), but it must carry frame-ancestors so a non-production build cannot be framed.
  const devCsp = String(dev['content-security-policy'] || '');
  assert(devCsp.includes("frame-ancestors 'self' https://aistudio.google.com"), 'S11a: development carries frame-ancestors', devCsp);
  assert(!devCsp.includes('default-src'), 'S11b: development stays without a restrictive CSP (Vite dev needs it)', devCsp);

  console.log('\n[PASS] verifyCspHeaders1 COMPLETE: production CSP 11/11');
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
