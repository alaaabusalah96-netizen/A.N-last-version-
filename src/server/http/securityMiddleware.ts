import helmet from 'helmet';
import { Application } from 'express';

/**
 * Applies security headers (Helmet) with minimal safe Content Security Policy.
 */
export function applySecurityMiddleware(app: Application): void {
  const isProd = process.env.NODE_ENV === 'production';

  // Respect TRUST_PROXY environment variable
  if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
  }

  // Production-grade minimal Content Security Policy
  app.use(
    helmet({
      // Production gets the full policy. Every other environment gets frame-ancestors ONLY: helmet's
      // defaults are switched off there so the Vite dev server keeps its inline scripts, while the app
      // is still protected against being framed by anyone except us and AI Studio.
      contentSecurityPolicy: isProd
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"], // Removed 'unsafe-inline' and 'unsafe-eval' unless proven necessary
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'https:'],
              connectSrc: ["'self'"],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              formAction: ["'self'"],
              frameAncestors: ["'self'", 'https://aistudio.google.com'],
            },
          }
        : {
            // helmet refuses a policy with no default-src; this sentinel drops default-src while keeping
            // the directive below, so development gets frame-ancestors and nothing else (Vite dev unaffected).
            useDefaults: false,
            directives: {
              defaultSrc: helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc,
              frameAncestors: ["'self'", 'https://aistudio.google.com'],
            },
          },
      crossOriginEmbedderPolicy: false,
      // X-Frame-Options is deliberately off: it cannot express a list of allowed embedders, and the app
      // is embedded by AI Studio. frame-ancestors below carries the same protection in every environment.
      frameguard: false,
    })
  );

  // Helmet 8 ships no Permissions-Policy middleware (checked against helmetjs.github.io), so the header
  // is written here: every powerful feature the app does not use is switched off for all origins.
  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()'
    );
    next();
  });
}
