import { ApplicationConfig, mergeApplicationConfig } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { appConfig } from './app.config';
import { serverRoutes } from './app.routes.server';
import { API_BASE_URL } from './core/api';
import { SITE_ORIGIN } from './core/seo';

/**
 * While rendering on the server there is no page origin to make requests relative
 * to, so API calls go straight to the API process. `API_PROXY_TARGET` is the same
 * value the SSR server proxies browser traffic to; `API_URL` is the fallback for
 * deployments that terminate both behind one router.
 */
function normalizeOrigin(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  // Hosts that expose service addresses as bare hostnames are assumed to be https.
  return /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function apiOrigin(): string {
  const env = process.env;
  return normalizeOrigin(env['API_PROXY_TARGET'] || env['API_URL'], 'http://localhost:3000');
}

function siteOrigin(): string {
  return normalizeOrigin(process.env['APP_URL'], 'http://localhost:4200');
}

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    { provide: API_BASE_URL, useFactory: apiOrigin },
    { provide: SITE_ORIGIN, useFactory: siteOrigin },
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
