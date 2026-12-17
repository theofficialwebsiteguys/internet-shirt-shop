import type { LinkItem } from '@iss/shared-types';
import { DRAFT_POLICIES, type PolicyContent } from './policy-drafts.js';

/**
 * Owner-configurable store settings, persisted in `store_settings` (one JSON value per key).
 * Everything here is editable from Admin > Settings without code changes.
 */

export interface StorefrontSettings {
  storeName: string;
  logoUrl: string | null;
  tagline: string;
  heroHeading: string;
  heroText: string;
  utilityBarItems: string[];
  featuredCollectionId: string | null;
}

export interface BusinessSettings {
  legalName: string | null;
  displayAddress: string | null;
  contactEmail: string | null;
  supportPhone: string | null;
  supportHours: string | null;
  responseTime: string | null;
}

export interface SocialSettings {
  links: LinkItem[];
}

export interface CheckoutSettings {
  /** Payment methods shown in the footer/cart. Must match what Stripe Checkout actually offers. */
  displayedPaymentMethods: string[];
  allowPromotionCodes: boolean;
  collectPhone: boolean;
  /** Owner confirms the sales-tax approach (registrations, Stripe Tax config) before live checkout. */
  salesTaxReviewed: boolean;
  checkoutSessionMinutes: number;
}

export interface FulfillmentSettings {
  /** Admin emergency pause. Applies in every mode, including mock. */
  paused: boolean;
  pausedReason: string | null;
  /** Shop selected in Admin > Integrations when PRINTIFY_SHOP_ID is not set. */
  printifyShopId: string | null;
  /** Printify can email customers itself; the website sends shipment emails, so this stays off by default. */
  printifySendsShippingNotifications: boolean;
  /** Mock mode: require admin approval like MANUAL mode (true) or go straight to production (false). */
  mockRequireApproval: boolean;
  /** Mock mode: outcome of the next simulated submission. */
  mockNextSubmitOutcome: 'success' | 'reject' | 'timeout';
}

export interface AnalyticsSettings {
  ga4MeasurementId: string | null;
  metaPixelId: string | null;
  tiktokPixelId: string | null;
}

export interface PricingSettings {
  /** Retail price (cents) applied to newly imported variants, by size. Owner-defined. */
  defaultSizePrices: Record<string, number>;
  fallbackPriceCents: number;
}

export interface SizeChartRow {
  size: string;
  widthIn: string | null;
  lengthIn: string | null;
  sleeveIn: string | null;
}

export interface GarmentProfile {
  key: string;
  manufacturer: string;
  garmentModel: string;
  garmentType: string;
  material: string;
  fit: string;
  fabricWeight: string;
  careInstructions: string[];
  features: string[];
  summary: string;
  sizeChart: SizeChartRow[];
  /** False until the owner verifies the specs against the configured Printify provider. */
  verified: boolean;
}

export interface CatalogSyncStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastResult: Record<string, unknown> | null;
}

export type PoliciesSettings = Record<string, PolicyContent>;

export interface SettingsMap {
  storefront: StorefrontSettings;
  business: BusinessSettings;
  social: SocialSettings;
  checkout: CheckoutSettings;
  fulfillment: FulfillmentSettings;
  analytics: AnalyticsSettings;
  pricing: PricingSettings;
  garmentProfiles: GarmentProfile[];
  policies: PoliciesSettings;
  catalogSync: CatalogSyncStatus;
}

export type SettingsKey = keyof SettingsMap;

/** Owner-defined starting retail prices (cents) from the launch brief. */
export const INITIAL_SIZE_PRICES: Record<string, number> = {
  S: 2599, M: 2599, L: 2599, XL: 2599, '2XL': 2899, '3XL': 3099, '4XL': 3299,
};

export const SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];

export function sizeRank(size: string): number {
  const normalized = size.trim().toUpperCase().replace(/^XXL$/, '2XL').replace(/^XXXL$/, '3XL');
  const idx = SIZE_ORDER.indexOf(normalized);
  return idx === -1 ? 100 : idx;
}

export const COMFORT_COLORS_1717: GarmentProfile = {
  key: 'comfort-colors-1717',
  manufacturer: 'Comfort Colors',
  garmentModel: '1717',
  garmentType: 'Unisex Garment-Dyed T-Shirt',
  material: '100% ring-spun US cotton',
  fit: 'Relaxed unisex fit',
  fabricWeight: '6.1 oz',
  careInstructions: [
    'Machine wash cold, inside out, with like colors',
    'Non-chlorine bleach only, as needed',
    'Tumble dry low',
    'Do not iron directly on the print',
    'Do not dry clean',
  ],
  features: ['Garment-dyed finish', 'Pre-shrunk fabric', 'Printed to order'],
  summary:
    'Our shirts are printed on the Comfort Colors 1717, a heavyweight garment-dyed T-shirt made from 100% ring-spun US cotton. ' +
    'Garment dyeing gives each shirt a soft, lived-in feel and a relaxed unisex fit. Blank garments are made by Comfort Colors; ' +
    'each shirt is printed to order by our fulfillment partner.',
  sizeChart: [],
  verified: false,
};

export const DEFAULT_SETTINGS: SettingsMap = {
  storefront: {
    storeName: 'Internet Shirt Shop',
    logoUrl: null,
    tagline: 'Everyday graphic T-shirts',
    heroHeading: 'Everyday Graphic T-Shirts',
    heroText: 'Quality garments. Comfortable fits. A variety of colors and designs.',
    utilityBarItems: ['Made-to-order apparel', 'US shipping'],
    featuredCollectionId: null,
  },
  business: {
    legalName: null,
    displayAddress: null,
    contactEmail: null,
    supportPhone: null,
    supportHours: null,
    responseTime: null,
  },
  social: { links: [] },
  checkout: {
    displayedPaymentMethods: ['Visa', 'Mastercard', 'American Express', 'Discover'],
    allowPromotionCodes: false,
    collectPhone: true,
    salesTaxReviewed: false,
    checkoutSessionMinutes: 60,
  },
  fulfillment: {
    paused: false,
    pausedReason: null,
    printifyShopId: null,
    printifySendsShippingNotifications: false,
    mockRequireApproval: true,
    mockNextSubmitOutcome: 'success',
  },
  analytics: { ga4MeasurementId: null, metaPixelId: null, tiktokPixelId: null },
  pricing: { defaultSizePrices: { ...INITIAL_SIZE_PRICES }, fallbackPriceCents: 2599 },
  garmentProfiles: [COMFORT_COLORS_1717],
  policies: DRAFT_POLICIES,
  catalogSync: { lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastResult: null },
};
