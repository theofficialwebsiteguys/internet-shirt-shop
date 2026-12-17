import { Op, QueryTypes } from 'sequelize';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { BackgroundJob, EmailNotification, Product, ProductVariant, ShippingRule, WebhookEvent } from '../../database/models/index.js';
import { getEmailTransport, getPrintifyClient, getStripeGateway } from '../../integrations/registry.js';
import { errorMessage } from '../../utils/errors.js';
import { checkoutAvailability } from '../payments/checkout.service.js';
import { getPauseState } from '../fulfillment/fulfillment.service.js';
import { printifyWebhookUrl } from '../fulfillment/printify-webhook.service.js';
import { getSetting } from '../settings/settings.service.js';

/** Integration health for Admin > Integrations. Never returns credentials. */
export async function getIntegrationStatus() {
  const config = getConfig();
  const [availability, pause, fulfillmentSettings, catalogSync] = await Promise.all([
    checkoutAvailability(), getPauseState(), getSetting('fulfillment'), getSetting('catalogSync'),
  ]);
  const lastEvent = (provider: string) => WebhookEvent.findOne({ where: { provider }, order: [['receivedAt', 'DESC']], attributes: ['eventType', 'receivedAt', 'status', 'livemode'] });
  const [lastStripe, lastPrintify, failedWebhooks] = await Promise.all([
    lastEvent('stripe'),
    lastEvent('printify'),
    WebhookEvent.count({ where: { status: 'failed', receivedAt: { [Op.gt]: new Date(Date.now() - 7 * 86400_000) } } }),
  ]);
  const [jobStats] = await getSequelize().query<Record<string, string | null>>(
    `SELECT COUNT(*) FILTER (WHERE status = 'pending') AS pending,
            COUNT(*) FILTER (WHERE status = 'pending' AND run_at <= now()) AS due,
            COUNT(*) FILTER (WHERE status = 'running') AS running,
            COUNT(*) FILTER (WHERE status = 'dead') AS dead,
            EXTRACT(EPOCH FROM (now() - MIN(run_at) FILTER (WHERE status = 'pending' AND run_at <= now())))::int AS oldest_due_seconds
       FROM background_jobs`,
    { type: QueryTypes.SELECT },
  );
  const [lastEmail, failedEmails] = await Promise.all([
    EmailNotification.findOne({ where: { status: 'sent' }, order: [['sentAt', 'DESC']], attributes: ['sentAt', 'type'] }),
    EmailNotification.count({ where: { status: 'failed' } }),
  ]);
  const recentErrors = await recentIntegrationErrors();
  return {
    environment: config.env,
    payments: {
      mode: config.payments.mode,
      stripeKeyMode: config.payments.stripeKeyMode,
      stripeConfigured: Boolean(config.payments.stripeSecretKey),
      webhookSecretConfigured: Boolean(config.payments.stripeWebhookSecret),
      liveCheckoutEnabled: config.payments.liveCheckoutEnabled,
      stripeTaxEnabled: config.payments.stripeTaxEnabled,
      checkoutAvailable: availability.available,
      checkoutUnavailableReason: availability.reason,
      webhookUrl: `${config.apiUrl}/api/webhooks/stripe`,
      lastWebhook: lastStripe,
    },
    printify: {
      tokenConfigured: Boolean(config.printify.apiToken),
      catalogSource: config.printify.apiToken ? 'printify' : 'mock',
      shopIdFromEnvironment: config.printify.shopId,
      shopIdFromSettings: fulfillmentSettings.printifyShopId,
      webhookSecretConfigured: Boolean(config.printify.webhookSecret),
      webhookUrl: printifyWebhookUrl(),
      lastWebhook: lastPrintify,
      sendsShippingNotifications: fulfillmentSettings.printifySendsShippingNotifications,
    },
    fulfillment: {
      mode: config.fulfillment.mode,
      pause,
      allowTestPayments: config.fulfillment.allowTestPayments,
      mockRequireApproval: fulfillmentSettings.mockRequireApproval,
      mockNextSubmitOutcome: fulfillmentSettings.mockNextSubmitOutcome,
    },
    email: {
      provider: config.email.provider,
      activeTransport: getEmailTransport().name,
      from: config.email.from,
      ownerAlertEmailConfigured: Boolean(config.email.ownerAlertEmail),
      lastSent: lastEmail,
      failedCount: failedEmails,
    },
    catalogSync: { ...catalogSync, scheduled: config.jobs.catalogSyncEnabled, intervalMinutes: config.jobs.catalogSyncIntervalMinutes },
    jobs: {
      processingEnabled: config.jobs.processingEnabled,
      pending: Number(jobStats?.pending ?? 0),
      due: Number(jobStats?.due ?? 0),
      running: Number(jobStats?.running ?? 0),
      dead: Number(jobStats?.dead ?? 0),
      oldestDueSeconds: jobStats?.oldest_due_seconds === null || jobStats?.oldest_due_seconds === undefined ? null : Number(jobStats.oldest_due_seconds),
    },
    webhooks: { failedLast7Days: failedWebhooks },
    devToolsEnabled: config.devToolsEnabled,
    configWarnings: config.warnings,
    recentErrors,
  };
}

async function recentIntegrationErrors() {
  const [webhooks, jobs, emails, products] = await Promise.all([
    WebhookEvent.findAll({ where: { status: 'failed' }, order: [['receivedAt', 'DESC']], limit: 5, attributes: ['provider', 'eventType', 'error', 'receivedAt'] }),
    BackgroundJob.findAll({ where: { status: 'dead' }, order: [['updatedAt', 'DESC']], limit: 5, attributes: ['id', 'type', 'lastError', 'updatedAt'] }),
    EmailNotification.findAll({ where: { status: 'failed' }, order: [['updatedAt', 'DESC']], limit: 5, attributes: ['type', 'lastError', 'updatedAt'] }),
    Product.findAll({ where: { syncStatus: { [Op.in]: ['error', 'missing'] } }, limit: 5, attributes: ['id', 'name', 'syncStatus', 'syncError', 'lastSyncedAt'] }),
  ]);
  return [
    ...webhooks.map((w) => ({ source: `webhook:${w.provider}`, message: `${w.eventType}: ${w.error ?? ''}`, at: w.receivedAt })),
    ...jobs.map((j) => ({ source: `job:${j.type}`, message: j.lastError ?? '', at: j.updatedAt, jobId: j.id })),
    ...emails.map((e) => ({ source: `email:${e.type}`, message: e.lastError ?? '', at: e.updatedAt })),
    ...products.map((p) => ({ source: 'catalog', message: `${p.name}: ${p.syncStatus} ${p.syncError ?? ''}`, at: p.lastSyncedAt })),
  ].sort((a, b) => new Date(b.at ?? 0).getTime() - new Date(a.at ?? 0).getTime()).slice(0, 15);
}

/** Safe, read-only diagnostics. None of these create orders, charge money or send email. */
export async function runDiagnostic(name: 'stripe' | 'printify' | 'email'): Promise<{ ok: boolean; detail: string; data?: unknown }> {
  try {
    if (name === 'stripe') {
      if (getConfig().payments.mode !== 'stripe') return { ok: true, detail: 'PAYMENTS_MODE=mock: Stripe is not used.' };
      const gateway = getStripeGateway();
      await gateway.stripe.checkout.sessions.list({ limit: 1 });
      return { ok: true, detail: `Connected to Stripe (${getConfig().payments.stripeKeyMode} mode). Read-only request succeeded.` };
    }
    if (name === 'printify') {
      const client = getPrintifyClient();
      if (!client) return { ok: false, detail: 'PRINTIFY_API_TOKEN is not configured. The mock catalog is in use.' };
      const shops = await client.listShops();
      return { ok: true, detail: `Connected. ${shops.length} shop(s) visible to this token.`, data: shops };
    }
    const result = await getEmailTransport().verify();
    return { ok: result.ok, detail: result.detail };
  } catch (err) {
    return { ok: false, detail: errorMessage(err) };
  }
}

type CheckStatus = 'ok' | 'todo' | 'warning';

/** Computed production launch checklist (also documented in docs/LAUNCH_CHECKLIST.md). */
export async function getLaunchChecklist() {
  const config = getConfig();
  const [checkout, business, policies, profiles, pause] = await Promise.all([
    getSetting('checkout'), getSetting('business'), getSetting('policies'), getSetting('garmentProfiles'), getPauseState(),
  ]);
  const published = await Product.findAll({ where: { status: 'published' }, attributes: ['id', 'name', 'fulfillmentProvider'] });
  const reviewNeeded = await ProductVariant.count({ where: { needsPriceReview: true, removedAt: null }, include: [{ model: Product, as: 'product', where: { status: 'published' }, required: true }] });
  const rule = await ShippingRule.findOne({ where: { countryCode: 'US', isActive: true } });
  const liveStripeEvent = await WebhookEvent.findOne({ where: { provider: 'stripe', livemode: true } });
  const printifyEvent = await WebhookEvent.findOne({ where: { provider: 'printify' } });
  const unapproved = Object.entries(policies).filter(([, p]) => !p.approved).map(([k]) => k);
  const usedProfiles = profiles.filter((p) => p.key === 'comfort-colors-1717');

  const item = (key: string, label: string, ok: boolean, detail: string, severity: CheckStatus = 'todo') => ({ key, label, status: ok ? 'ok' as CheckStatus : severity, detail });
  const items = [
    item('legal_entity', 'Business legal name and contact email set', Boolean(business.legalName && business.contactEmail), 'Admin > Settings > Business.'),
    item('policies', 'All customer policies reviewed and approved', unapproved.length === 0, unapproved.length ? `Unapproved: ${unapproved.join(', ')}.` : 'All approved.'),
    item('garment_specs', 'Garment specifications verified against the Printify provider', usedProfiles.every((p) => p.verified), 'Admin > Settings > Garments: confirm specs, care instructions and size chart.'),
    item('size_chart', 'Size chart measurements entered', usedProfiles.every((p) => p.sizeChart.length > 0), 'Enter measurements from the Printify product page for the chosen provider.'),
    item('products_real', 'Published products are real Printify imports (no mock data)', published.length > 0 && published.every((p) => p.fulfillmentProvider === 'printify'), published.length ? `${published.filter((p) => p.fulfillmentProvider !== 'printify').length} mock product(s) published.` : 'No published products.'),
    item('prices_reviewed', 'All published variants have reviewed prices', reviewNeeded === 0, `${reviewNeeded} variant(s) need review.`),
    item('shipping_costs', 'Shipping rule includes verified provider cost estimates', Boolean(rule && rule.estimatedProviderFirstItemCents !== null && rule.estimatedProviderAdditionalItemCents !== null), 'Admin > Settings > Shipping: enter Printify first/additional item shipping costs.'),
    item('stripe_live', 'Stripe live key configured (production)', config.payments.mode === 'stripe' && config.payments.stripeKeyMode === 'live', `Current: ${config.payments.mode}${config.payments.stripeKeyMode ? ` (${config.payments.stripeKeyMode})` : ''}.`),
    item('stripe_webhook', 'Stripe live webhook received', Boolean(liveStripeEvent), 'Configure the live webhook endpoint in Stripe (docs/STRIPE_SETUP.md).'),
    item('sales_tax', 'Sales tax approach reviewed and approved', checkout.salesTaxReviewed, 'Admin > Settings > Checkout. Stripe Tax does not register or remit for you.'),
    item('live_checkout', 'LIVE_CHECKOUT_ENABLED=true', config.payments.liveCheckoutEnabled, 'Set only after every other item is complete.'),
    item('fulfillment_mode', 'Fulfillment mode is MANUAL or AUTOMATIC', config.fulfillment.mode !== 'mock', `Current: ${config.fulfillment.mode}.`),
    item('printify_connected', 'Printify token and shop configured', Boolean(config.printify.apiToken && config.printify.shopId), 'docs/PRINTIFY_SETUP.md steps 8-11.'),
    item('printify_manual_approval', 'Printify shop set to manual order approval (verified by owner)', false, 'Cannot be checked via the API. Confirm in Printify store settings; new stores auto-approve orders after 24 hours.', 'warning'),
    item('printify_webhooks', 'Printify webhooks registered and received', Boolean(config.printify.webhookSecret && printifyEvent), 'Admin > Integrations > Register webhooks.'),
    item('fulfillment_unpaused', 'Fulfillment unpaused for launch', !pause.paused, pause.reason ?? 'Running.', 'warning'),
    item('email', 'Real email provider configured with alert address', config.email.provider !== 'mock' && Boolean(config.email.ownerAlertEmail), `Provider: ${config.email.provider}.`),
    item('test_order', 'Controlled end-to-end integration test completed', false, 'docs/PRINTIFY_SETUP.md step 20. Confirm manually.', 'warning'),
  ];
  return { items, complete: items.every((i) => i.status === 'ok') };
}
