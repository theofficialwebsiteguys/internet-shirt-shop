import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { FulfillmentMode, PaymentsMode } from '@iss/shared-types';

/**
 * Environment configuration, validated once at startup.
 *
 * Validation is mode-aware: the app runs locally with no credentials in mock mode,
 * but refuses to start in combinations that could take real money without fulfilling,
 * or fulfill real orders without the required safeguards.
 */

function loadDotEnv() {
  if (process.env['NODE_ENV'] === 'test' || process.env['ISS_SKIP_DOTENV'] === 'true') return;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env['ENV_FILE'],
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(here, '../../../../.env'),
    resolve(here, '../../../.env'),
  ].filter((p): p is string => Boolean(p));
  for (const file of candidates) {
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
  }
}

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? null : v.trim()));

const int = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number.parseInt(v, 10)))
    .pipe(z.number().int());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(3000),
  APP_URL: z.string().url().default('http://localhost:4200'),
  API_URL: z.string().url().default('http://localhost:3000'),
  CORS_ALLOWED_ORIGINS: optionalString,
  TRUST_PROXY: int(1),

  DATABASE_URL: optionalString,
  TEST_DATABASE_URL: optionalString,
  DATABASE_SSL: bool(false),

  SESSION_SECRET: optionalString,
  TRACKING_TOKEN_SECRET: optionalString,

  PAYMENTS_MODE: z.enum(['mock', 'stripe']).default('mock'),
  LIVE_CHECKOUT_ENABLED: bool(false),
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  STRIPE_TAX_ENABLED: bool(false),
  CHECKOUT_ALLOWED_COUNTRIES: z.string().optional().default('US'),

  PRINTIFY_API_TOKEN: optionalString,
  PRINTIFY_SHOP_ID: optionalString,
  PRINTIFY_WEBHOOK_SECRET: optionalString,
  PRINTIFY_API_BASE_URL: z.string().url().default('https://api.printify.com'),

  FULFILLMENT_MODE: z.enum(['mock', 'manual', 'automatic']).default('mock'),
  FULFILLMENT_PAUSED: bool(true),
  FULFILLMENT_ALLOW_TEST_PAYMENTS: bool(false),

  EMAIL_PROVIDER: z.enum(['mock', 'smtp', 'resend']).default('mock'),
  EMAIL_FROM: optionalString,
  EMAIL_REPLY_TO: optionalString,
  OWNER_ALERT_EMAIL: optionalString,
  SMTP_HOST: optionalString,
  SMTP_PORT: int(587),
  SMTP_SECURE: bool(false),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  RESEND_API_KEY: optionalString,
  EMAIL_ALLOW_SEND_IN_DEVELOPMENT: bool(false),

  CATALOG_SYNC_ENABLED: bool(false),
  CATALOG_SYNC_INTERVAL_MINUTES: int(360),
  JOB_PROCESSING_ENABLED: bool(true),
  JOB_POLL_INTERVAL_MS: int(2000),

  DEFAULT_CURRENCY: z
    .string()
    .default('USD')
    .transform((v) => v.toUpperCase())
    .pipe(z.string().length(3)),
});

export type StripeKeyMode = 'test' | 'live' | null;

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  isTest: boolean;
  port: number;
  appUrl: string;
  apiUrl: string;
  corsOrigins: string[];
  trustProxy: number;
  database: { url: string; ssl: boolean };
  security: { sessionSecret: string; trackingTokenSecret: string };
  payments: {
    mode: PaymentsMode;
    liveCheckoutEnabled: boolean;
    stripeSecretKey: string | null;
    stripeWebhookSecret: string | null;
    stripeTaxEnabled: boolean;
    stripeKeyMode: StripeKeyMode;
    allowedCountries: string[];
  };
  printify: {
    apiToken: string | null;
    shopId: string | null;
    webhookSecret: string | null;
    baseUrl: string;
    userAgent: string;
  };
  fulfillment: { mode: FulfillmentMode; pausedByEnvironment: boolean; allowTestPayments: boolean };
  email: {
    provider: 'mock' | 'smtp' | 'resend';
    from: string;
    replyTo: string | null;
    ownerAlertEmail: string | null;
    smtp: { host: string | null; port: number; secure: boolean; user: string | null; password: string | null };
    resendApiKey: string | null;
    allowSendInDevelopment: boolean;
  };
  jobs: {
    processingEnabled: boolean;
    pollIntervalMs: number;
    catalogSyncEnabled: boolean;
    catalogSyncIntervalMinutes: number;
  };
  currency: string;
  /** Mock/simulation endpoints. Never enabled in production. */
  devToolsEnabled: boolean;
  warnings: string[];
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

const DEV_SESSION_SECRET = 'development-only-session-secret-not-for-production-use';
const DEV_TRACKING_SECRET = 'development-only-tracking-secret-not-for-production-use';

export function buildConfig(source: NodeJS.ProcessEnv): AppConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const e = parsed.data;
  const problems: string[] = [];
  const warnings: string[] = [];
  const isProduction = e.NODE_ENV === 'production';
  const isTest = e.NODE_ENV === 'test';

  // ---- Secrets -----------------------------------------------------------
  let sessionSecret = e.SESSION_SECRET;
  let trackingSecret = e.TRACKING_TOKEN_SECRET;
  if (isProduction) {
    if (!sessionSecret || sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters in production.');
    if (!trackingSecret || trackingSecret.length < 32) problems.push('TRACKING_TOKEN_SECRET must be at least 32 characters in production.');
    if (sessionSecret && sessionSecret === trackingSecret) problems.push('SESSION_SECRET and TRACKING_TOKEN_SECRET must differ.');
    if (!e.APP_URL.startsWith('https://')) problems.push('APP_URL must use https:// in production.');
    if (!e.API_URL.startsWith('https://')) problems.push('API_URL must use https:// in production.');
  } else {
    if (!sessionSecret) {
      sessionSecret = DEV_SESSION_SECRET;
      if (!isTest) warnings.push('SESSION_SECRET not set; using an insecure development default.');
    }
    if (!trackingSecret) {
      trackingSecret = DEV_TRACKING_SECRET;
      if (!isTest) warnings.push('TRACKING_TOKEN_SECRET not set; using an insecure development default.');
    }
  }

  // ---- Database ----------------------------------------------------------
  const databaseUrl = isTest ? e.TEST_DATABASE_URL ?? e.DATABASE_URL : e.DATABASE_URL;
  if (!databaseUrl) problems.push(isTest ? 'TEST_DATABASE_URL is required for tests.' : 'DATABASE_URL is required.');

  // ---- Payments ----------------------------------------------------------
  let stripeKeyMode: StripeKeyMode = null;
  if (e.STRIPE_SECRET_KEY) {
    if (/^(sk|rk)_live_/.test(e.STRIPE_SECRET_KEY)) stripeKeyMode = 'live';
    else if (/^(sk|rk)_test_/.test(e.STRIPE_SECRET_KEY)) stripeKeyMode = 'test';
    else problems.push('STRIPE_SECRET_KEY must start with sk_test_, sk_live_, rk_test_ or rk_live_.');
  }
  if (e.PAYMENTS_MODE === 'stripe') {
    if (!e.STRIPE_SECRET_KEY) problems.push('PAYMENTS_MODE=stripe requires STRIPE_SECRET_KEY.');
    if (!e.STRIPE_WEBHOOK_SECRET) problems.push('PAYMENTS_MODE=stripe requires STRIPE_WEBHOOK_SECRET (orders are only fulfilled from verified webhooks).');
    else if (!e.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) problems.push('STRIPE_WEBHOOK_SECRET must start with whsec_.');
    if (stripeKeyMode === 'live' && !isProduction) {
      problems.push('Live Stripe keys are only accepted when NODE_ENV=production.');
    }
    if (stripeKeyMode === 'live' && e.FULFILLMENT_MODE === 'mock') {
      problems.push('A live Stripe key requires FULFILLMENT_MODE=manual or automatic; customers must never pay for orders that will not be fulfilled.');
    }
    if (stripeKeyMode === 'live' && !e.LIVE_CHECKOUT_ENABLED) {
      warnings.push('Live Stripe key configured but LIVE_CHECKOUT_ENABLED=false; checkout is disabled.');
    }
  } else if (isProduction) {
    problems.push('PAYMENTS_MODE=mock is not allowed when NODE_ENV=production.');
  }

  // ---- Fulfillment -------------------------------------------------------
  if (e.FULFILLMENT_MODE !== 'mock') {
    if (!e.PRINTIFY_API_TOKEN) problems.push(`FULFILLMENT_MODE=${e.FULFILLMENT_MODE} requires PRINTIFY_API_TOKEN.`);
    if (!e.PRINTIFY_SHOP_ID) problems.push(`FULFILLMENT_MODE=${e.FULFILLMENT_MODE} requires PRINTIFY_SHOP_ID.`);
    if (isProduction && !e.PRINTIFY_WEBHOOK_SECRET) problems.push('PRINTIFY_WEBHOOK_SECRET is required for real fulfillment in production.');
    if (e.FULFILLMENT_MODE === 'automatic') warnings.push('FULFILLMENT_MODE=automatic: paid orders go straight to production.');
  }
  if (e.FULFILLMENT_ALLOW_TEST_PAYMENTS && isProduction && stripeKeyMode === 'live') {
    warnings.push('FULFILLMENT_ALLOW_TEST_PAYMENTS has no effect with a live Stripe key.');
  }

  // ---- Email -------------------------------------------------------------
  if (e.EMAIL_PROVIDER === 'smtp' && !e.SMTP_HOST) problems.push('EMAIL_PROVIDER=smtp requires SMTP_HOST.');
  if (e.EMAIL_PROVIDER === 'resend' && !e.RESEND_API_KEY) problems.push('EMAIL_PROVIDER=resend requires RESEND_API_KEY.');
  if (isProduction) {
    if (e.EMAIL_PROVIDER === 'mock') problems.push('EMAIL_PROVIDER=mock is not allowed in production; customers must receive order emails.');
    if (!e.EMAIL_FROM) problems.push('EMAIL_FROM is required in production.');
    if (!e.OWNER_ALERT_EMAIL) warnings.push('OWNER_ALERT_EMAIL is not set; internal alerts will only appear in the admin dashboard.');
  }

  if (problems.length) throw new ConfigError(problems);

  const appUrl = e.APP_URL.replace(/\/+$/, '');
  const corsOrigins = [appUrl, ...(e.CORS_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/+$/, ''))].filter(Boolean);

  return {
    env: e.NODE_ENV,
    isProduction,
    isTest,
    port: e.PORT,
    appUrl,
    apiUrl: e.API_URL.replace(/\/+$/, ''),
    corsOrigins: [...new Set(corsOrigins)],
    trustProxy: e.TRUST_PROXY,
    database: { url: databaseUrl!, ssl: e.DATABASE_SSL },
    security: { sessionSecret: sessionSecret!, trackingTokenSecret: trackingSecret! },
    payments: {
      mode: e.PAYMENTS_MODE,
      liveCheckoutEnabled: e.LIVE_CHECKOUT_ENABLED,
      stripeSecretKey: e.STRIPE_SECRET_KEY,
      stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET,
      stripeTaxEnabled: e.STRIPE_TAX_ENABLED,
      stripeKeyMode,
      allowedCountries: e.CHECKOUT_ALLOWED_COUNTRIES.split(',').map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
    },
    printify: {
      apiToken: e.PRINTIFY_API_TOKEN,
      shopId: e.PRINTIFY_SHOP_ID,
      webhookSecret: e.PRINTIFY_WEBHOOK_SECRET,
      baseUrl: e.PRINTIFY_API_BASE_URL.replace(/\/+$/, ''),
      userAgent: 'InternetShirtShop/0.1 (Node.js)',
    },
    fulfillment: {
      mode: e.FULFILLMENT_MODE,
      pausedByEnvironment: e.FULFILLMENT_MODE !== 'mock' && e.FULFILLMENT_PAUSED,
      allowTestPayments: e.FULFILLMENT_ALLOW_TEST_PAYMENTS,
    },
    email: {
      provider: e.EMAIL_PROVIDER,
      from: e.EMAIL_FROM ?? 'Internet Shirt Shop <orders@example.com>',
      replyTo: e.EMAIL_REPLY_TO,
      ownerAlertEmail: e.OWNER_ALERT_EMAIL,
      smtp: { host: e.SMTP_HOST, port: e.SMTP_PORT, secure: e.SMTP_SECURE, user: e.SMTP_USER, password: e.SMTP_PASSWORD },
      resendApiKey: e.RESEND_API_KEY,
      allowSendInDevelopment: e.EMAIL_ALLOW_SEND_IN_DEVELOPMENT,
    },
    jobs: {
      processingEnabled: e.JOB_PROCESSING_ENABLED,
      pollIntervalMs: Math.max(250, e.JOB_POLL_INTERVAL_MS),
      catalogSyncEnabled: e.CATALOG_SYNC_ENABLED,
      catalogSyncIntervalMinutes: Math.max(15, e.CATALOG_SYNC_INTERVAL_MINUTES),
    },
    currency: e.DEFAULT_CURRENCY,
    devToolsEnabled: !isProduction && (e.PAYMENTS_MODE === 'mock' || e.FULFILLMENT_MODE === 'mock'),
    warnings,
  };
}

let current: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!current) {
    loadDotEnv();
    current = buildConfig(process.env);
  }
  return current;
}

/** Test helper: replace the active configuration. */
export function setConfigForTesting(overrides: Partial<NodeJS.ProcessEnv>): AppConfig {
  current = buildConfig({ ...process.env, ...overrides });
  return current;
}
