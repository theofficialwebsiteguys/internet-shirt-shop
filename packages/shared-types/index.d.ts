/**
 * Shared API contracts for Internet Shirt Shop.
 *
 * This package is TYPE-ONLY. Always import it with `import type { ... }` so that
 * nothing is emitted at runtime. All monetary values are integer cents.
 */

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'failed'
  | 'expired'
  | 'partially_refunded'
  | 'refunded'
  | 'disputed';

export type FulfillmentStatus =
  | 'not_submitted'
  | 'awaiting_approval'
  | 'submitted'
  | 'in_production'
  | 'partially_shipped'
  | 'shipped'
  | 'delivered'
  | 'failed'
  | 'cancelled';

export type FulfillmentMode = 'mock' | 'manual' | 'automatic';
export type PaymentsMode = 'mock' | 'stripe';
/** Where an order's money came from. Mock and test orders never reach real fulfillment by default. */
export type OrderMode = 'mock' | 'test' | 'live';
export type ProductStatus = 'draft' | 'published' | 'archived';
export type FulfillmentProviderName = 'printify' | 'mock';
export type SalesChannel = 'website';
export type ImageView = 'front' | 'back' | 'other';

// ---------------------------------------------------------------------------
// Public storefront
// ---------------------------------------------------------------------------

export interface LinkItem {
  label: string;
  url: string;
}

export interface ShippingSummary {
  country: string;
  firstItemCents: number;
  additionalItemCents: number;
  freeShippingThresholdCents: number | null;
  estimatedBusinessDaysMin: number | null;
  estimatedBusinessDaysMax: number | null;
}

export interface PublicSettings {
  storeName: string;
  logoUrl: string | null;
  tagline: string;
  utilityBarItems: string[];
  contactEmail: string | null;
  supportHours: string | null;
  supportResponseTime: string | null;
  businessName: string | null;
  businessAddress: string | null;
  socialLinks: LinkItem[];
  paymentMethods: string[];
  currency: string;
  analytics: {
    ga4MeasurementId: string | null;
    metaPixelId: string | null;
    tiktokPixelId: string | null;
  };
  paymentsMode: PaymentsMode;
  checkoutAvailable: boolean;
  checkoutUnavailableReason: string | null;
  allowPromotionCodes: boolean;
  featuredCollectionSlug: string | null;
  shipping: ShippingSummary[];
  /** True while any visible product uses sample (mock) variants or imagery. */
  hasMockCatalog: boolean;
  /** True when the API runs with mock payments or fulfillment. */
  isDemoMode: boolean;
}

export interface ColorOption {
  name: string;
  hex: string | null;
  imageUrl: string | null;
}

export interface CollectionRef {
  slug: string;
  name: string;
}

export interface ProductSummary {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  collection: CollectionRef | null;
  manufacturer: string | null;
  garmentModel: string | null;
  garmentType: string | null;
  shortDescription: string | null;
  priceFromCents: number;
  priceToCents: number;
  currency: string;
  colors: ColorOption[];
  sizes: string[];
  imageUrl: string | null;
  imageAlt: string;
  isMock: boolean;
}

export interface ProductImageDto {
  id: string;
  src: string;
  alt: string;
  view: ImageView;
  color: string | null;
}

export interface VariantDto {
  id: string;
  color: string;
  colorHex: string | null;
  size: string;
  priceCents: number;
  available: boolean;
}

export interface ProductDetail extends ProductSummary {
  description: string | null;
  material: string | null;
  fit: string | null;
  fabricWeight: string | null;
  careInstructions: string[];
  features: string[];
  variants: VariantDto[];
  images: ProductImageDto[];
  seoTitle: string | null;
  seoDescription: string | null;
}

export interface CollectionSummary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  featuredImageUrl: string | null;
  artworkUrl: string | null;
  productCount: number;
  marketingLinks: LinkItem[];
}

export interface CollectionDetail extends CollectionSummary {
  products: ProductSummary[];
  seoTitle: string | null;
  seoDescription: string | null;
}

export interface PolicyPage {
  key: string;
  title: string;
  body: string;
  approved: boolean;
  updatedAt: string | null;
}

// ---------------------------------------------------------------------------
// Cart and checkout
// ---------------------------------------------------------------------------

export interface CartLineInput {
  variantId: string;
  quantity: number;
}

export interface ValidatedCartLine {
  variantId: string;
  productId: string | null;
  productSlug: string | null;
  productName: string | null;
  color: string | null;
  size: string | null;
  imageUrl: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  available: boolean;
  maxQuantity: number;
  issue: string | null;
}

export interface ShippingQuote {
  amountCents: number;
  label: string;
  country: string;
  freeShippingApplied: boolean;
  freeShippingThresholdCents: number | null;
  remainingForFreeShippingCents: number | null;
  groups: Array<{ group: string; units: number; amountCents: number }>;
}

export interface CartValidationResponse {
  lines: ValidatedCartLine[];
  subtotalCents: number;
  shipping: ShippingQuote | null;
  estimatedTotalCents: number;
  currency: string;
  valid: boolean;
  checkoutAvailable: boolean;
  checkoutUnavailableReason: string | null;
}

export interface AttributionInput {
  sessionKey?: string;
  firstTouch?: AttributionTouch;
  lastTouch?: AttributionTouch;
}

export interface AttributionTouch {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  referrer?: string;
  landingPath?: string;
  clickIdType?: 'gclid' | 'fbclid' | 'ttclid';
  at?: string;
}

export interface CheckoutRequest {
  items: CartLineInput[];
  idempotencyKey: string;
  attribution?: AttributionInput;
}

export interface CheckoutResponse {
  orderNumber: string;
  checkoutUrl: string;
}

export interface OrderLineSummary {
  productName: string;
  productSlug: string | null;
  color: string;
  size: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  imageUrl: string | null;
}

export interface CheckoutStatusResponse {
  orderNumber: string;
  paymentStatus: PaymentStatus;
  maskedEmail: string | null;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  items: OrderLineSummary[];
  trackingUrl: string | null;
  /** Only present once payment is confirmed; used for de-duplicated purchase analytics. */
  purchaseEvent: {
    eventId: string;
    valueCents: number;
    currency: string;
    items: Array<{ id: string; name: string; variant: string; priceCents: number; quantity: number }>;
  } | null;
}

// ---------------------------------------------------------------------------
// Order tracking (public, token-protected)
// ---------------------------------------------------------------------------

export interface TrackingShipment {
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  items: Array<{ productName: string; color: string; size: string; quantity: number }>;
}

export interface TrackingTimelineEntry {
  label: string;
  at: string | null;
  complete: boolean;
}

export interface TrackingResponse {
  orderNumber: string;
  orderDate: string;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  statusLabel: string;
  statusDescription: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  refundedCents: number;
  items: OrderLineSummary[];
  shipments: TrackingShipment[];
  timeline: TrackingTimelineEntry[];
  shipTo: { name: string | null; city: string | null; region: string | null; country: string | null };
  support: { email: string | null; hours: string | null };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

// ---------------------------------------------------------------------------
// Size guide
// ---------------------------------------------------------------------------

export interface SizeChartRowDto {
  size: string;
  widthIn: string | null;
  lengthIn: string | null;
  sleeveIn: string | null;
}

export interface GarmentGuide {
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
  sizeChart: SizeChartRowDto[];
  /** False until the owner has verified the specs against the Printify provider. */
  verified: boolean;
}

// ---------------------------------------------------------------------------
// Support
// ---------------------------------------------------------------------------

export interface ContactRequest {
  name: string;
  email: string;
  orderNumber?: string | null;
  topic: string;
  message: string;
  /** Honeypot: must be empty. */
  website?: string;
}
