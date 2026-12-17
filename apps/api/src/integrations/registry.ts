import { getConfig } from '../config/env.js';
import { serviceUnavailable } from '../utils/errors.js';
import { createEmailTransport, type EmailTransport } from './email/email.transport.js';
import { MockPrintifyCatalogClient } from './printify/mock-data.js';
import { PrintifyClient, type PrintifyCatalogApi } from './printify/printify.client.js';
import { MockPaymentGateway } from './stripe/mock.gateway.js';
import type { PaymentGateway } from './stripe/payment-gateway.js';
import { StripeGateway } from './stripe/stripe.gateway.js';

/**
 * Central factory for external integrations. Decides real vs. mock from configuration so that
 * business logic never needs to know which one it is talking to. Tests replace instances via
 * `setIntegrationsForTesting`.
 */

interface Overrides {
  paymentGateway?: PaymentGateway;
  stripeGateway?: StripeGateway;
  printifyClient?: PrintifyClient;
  printifyCatalog?: PrintifyCatalogApi;
  emailTransport?: EmailTransport;
}

let overrides: Overrides = {};
const cache: Overrides = {};

export function setIntegrationsForTesting(next: Overrides): void {
  overrides = { ...overrides, ...next };
}

export function resetIntegrations(): void {
  overrides = {};
  for (const key of Object.keys(cache) as Array<keyof Overrides>) delete cache[key];
}

export function getPaymentGateway(): PaymentGateway {
  if (overrides.paymentGateway) return overrides.paymentGateway;
  const config = getConfig();
  if (config.payments.mode === 'mock') {
    return (cache.paymentGateway ??= new MockPaymentGateway(config.appUrl));
  }
  return getStripeGateway();
}

export function getStripeGateway(): StripeGateway {
  if (overrides.stripeGateway) return overrides.stripeGateway;
  const config = getConfig();
  if (!config.payments.stripeSecretKey) throw serviceUnavailable('Stripe is not configured.', 'stripe_not_configured');
  return (cache.stripeGateway ??= new StripeGateway(config.payments.stripeSecretKey, config.payments.stripeWebhookSecret));
}

/** Real Printify client. Only available when PRINTIFY_API_TOKEN is configured. */
export function getPrintifyClient(): PrintifyClient | null {
  if (overrides.printifyClient) return overrides.printifyClient;
  const config = getConfig();
  if (!config.printify.apiToken) return null;
  return (cache.printifyClient ??= new PrintifyClient({
    token: config.printify.apiToken,
    baseUrl: config.printify.baseUrl,
    userAgent: config.printify.userAgent,
  }));
}

/**
 * Catalog (read-only) client: the real API when a token exists, otherwise the clearly labelled
 * mock catalog so the import workflow can be rehearsed. The mock is never used in production.
 */
export function getPrintifyCatalog(): PrintifyCatalogApi {
  if (overrides.printifyCatalog) return overrides.printifyCatalog;
  const real = getPrintifyClient();
  if (real) return real;
  if (getConfig().isProduction) throw serviceUnavailable('PRINTIFY_API_TOKEN is not configured.', 'printify_not_configured');
  return (cache.printifyCatalog ??= new MockPrintifyCatalogClient());
}

export function getEmailTransport(): EmailTransport {
  if (overrides.emailTransport) return overrides.emailTransport;
  return (cache.emailTransport ??= createEmailTransport(getConfig()));
}
