import type { GarmentGuide, PolicyPage, PublicSettings } from '@iss/shared-types';
import { getConfig } from '../../config/env.js';
import { Collection } from '../../database/models/index.js';
import { notFound } from '../../utils/errors.js';
import { catalogHasMockData } from '../catalog/catalog.service.js';
import { checkoutAvailability } from '../payments/checkout.service.js';
import { shippingSummaries } from '../shipping/shipping.service.js';
import { getSetting } from './settings.service.js';

/** The browser-safe subset of configuration. Never includes credentials or internal settings. */
export async function getPublicSettings(): Promise<PublicSettings> {
  const config = getConfig();
  const [storefront, business, social, checkout, analytics, availability, hasMock] = await Promise.all([
    getSetting('storefront'), getSetting('business'), getSetting('social'), getSetting('checkout'), getSetting('analytics'),
    checkoutAvailability(), catalogHasMockData(),
  ]);
  const featured = storefront.featuredCollectionId
    ? await Collection.findOne({ where: { id: storefront.featuredCollectionId, isPublished: true }, attributes: ['slug'] })
    : null;
  return {
    storeName: storefront.storeName,
    logoUrl: storefront.logoUrl,
    tagline: storefront.tagline,
    utilityBarItems: storefront.utilityBarItems,
    contactEmail: business.contactEmail,
    supportHours: business.supportHours,
    supportResponseTime: business.responseTime,
    businessName: business.legalName,
    businessAddress: business.displayAddress,
    socialLinks: social.links.filter((l) => /^https:\/\//.test(l.url)),
    paymentMethods: checkout.displayedPaymentMethods,
    currency: config.currency,
    analytics: {
      ga4MeasurementId: analytics.ga4MeasurementId,
      metaPixelId: analytics.metaPixelId,
      tiktokPixelId: analytics.tiktokPixelId,
    },
    paymentsMode: config.payments.mode,
    checkoutAvailable: availability.available,
    checkoutUnavailableReason: availability.reason,
    allowPromotionCodes: checkout.allowPromotionCodes,
    featuredCollectionSlug: featured?.slug ?? null,
    shipping: await shippingSummaries(config.payments.allowedCountries),
    hasMockCatalog: hasMock,
    isDemoMode: config.payments.mode === 'mock' || config.fulfillment.mode === 'mock',
  };
}

export const POLICY_KEYS = ['shipping', 'returns', 'privacy', 'terms', 'faq', 'sizeGuide', 'contact'] as const;

export async function getPolicyPage(key: string): Promise<PolicyPage> {
  if (!(POLICY_KEYS as readonly string[]).includes(key)) throw notFound('Page not found.');
  const policies = await getSetting('policies');
  const page = policies[key];
  if (!page) throw notFound('Page not found.');
  return { key, title: page.title, body: page.body, approved: page.approved, updatedAt: page.updatedAt };
}

export async function getGarmentGuides(): Promise<GarmentGuide[]> {
  const profiles = await getSetting('garmentProfiles');
  return profiles.map((p) => ({ ...p, sizeChart: p.sizeChart.map((r) => ({ ...r })) }));
}
