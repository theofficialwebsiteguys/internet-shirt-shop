/**
 * Shapes of the admin API responses (`/api/admin/*`). These mirror what the API
 * returns today; fields the screens do not use are left out.
 */
import type { FulfillmentStatus, OrderMode, PaymentStatus, ProductStatus } from '@iss/shared-types';

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'admin';
}

export interface AdminSessionResponse {
  user: AdminUser;
  csrfToken: string;
}

export interface Paged<T> {
  total: number;
  page: number;
  pageSize: number;
}

export type ReportMode = OrderMode | 'all';

export interface AdminEnvironment {
  env: string;
  paymentsMode: 'mock' | 'stripe';
  fulfillmentMode: 'mock' | 'manual' | 'automatic';
  devToolsEnabled: boolean;
  appUrl: string;
  apiUrl: string;
}

export interface PauseState {
  paused: boolean;
  byEnvironment: boolean;
  byAdmin: boolean;
  reason: string | null;
}

// ---- Dashboard and analytics ---------------------------------------------------

export interface ReportRange {
  from: string;
  to: string;
  mode: ReportMode;
}

export interface LabelledTotal {
  label: string;
  units?: number;
  orders?: number;
  revenueCents: number;
}

export interface DashboardResponse {
  range: ReportRange;
  totals: {
    orders: number;
    unitsSold: number;
    grossProductRevenueCents: number;
    discountsCents: number;
    shippingRevenueCents: number;
    refundsCents: number;
    netSalesCents: number;
    taxCollectedCents: number;
    averageOrderValueCents: number;
    estimatedProductionCostCents: number;
    actualProductionCostCents: number;
    ordersWithActualProductionCost: number;
    estimatedShippingCostCents: number;
    actualShippingCostCents: number;
    fulfillmentTaxCents: number;
    processingFeesCents: number;
    ordersWithUnknownProcessingFee: number;
    estimatedContributionCents: number;
    confirmedContributionCents: number;
    confirmedOrders: number;
  };
  trend: Array<{ day: string; orders: number; revenueCents: number }>;
  bestSellers: { products: LabelledTotal[]; colors: LabelledTotal[]; sizes: LabelledTotal[] };
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    mode: OrderMode;
    customerName: string | null;
    totalCents: number;
    paymentStatus: PaymentStatus;
    fulfillmentStatus: FulfillmentStatus;
    createdAt: string;
  }>;
  operations: {
    deadJobs: number;
    pendingApprovals: number;
    heldOrders: number;
    failedFulfillment: number;
    attentionRequired: number;
  };
}

export interface AttributionReport {
  range: ReportRange;
  bySource: LabelledTotal[];
  byCampaign: LabelledTotal[];
  byLandingProduct: LabelledTotal[];
  byLandingCollection: LabelledTotal[];
  byReferrer: LabelledTotal[];
}

// ---- Orders --------------------------------------------------------------------

export interface OrderListItem {
  id: string;
  orderNumber: string;
  mode: OrderMode;
  createdAt: string;
  paidAt: string | null;
  customerName: string | null;
  email: string | null;
  units: number;
  totalCents: number;
  refundedCents: number;
  currency: string;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  holdReason: string | null;
  attention: string | null;
}

export interface OrderList extends Paged<OrderListItem> {
  orders: OrderListItem[];
}

export interface ShippingAddress {
  name: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  phone: string | null;
}

export interface OrderItem {
  id: string;
  productId: string | null;
  variantId: string | null;
  productName: string;
  productSlug: string | null;
  sku: string | null;
  colorName: string;
  size: string;
  imageUrl: string | null;
  quantity: number;
  unitPriceCents: number;
  lineSubtotalCents?: number;
  lineTotalCents?: number;
}

export interface PaymentRecord {
  id: string;
  provider: string;
  livemode: boolean;
  paymentIntentId: string | null;
  chargeId: string | null;
  status: string;
  amountCents: number;
  amountRefundedCents: number;
  currency: string;
  feeCents: number | null;
  netCents: number | null;
  paymentMethodType: string | null;
  createdAt: string;
}

export interface RefundRecord {
  id: string;
  provider: string;
  providerRefundId: string | null;
  amountCents: number;
  currency: string;
  status: string;
  reason: string | null;
  note: string | null;
  createdAt: string;
}

export interface FulfillmentOrderRecord {
  id: string;
  provider: string;
  shopId: string | null;
  externalReference: string;
  externalOrderId: string | null;
  submissionState: string;
  status: string;
  providerStatus: string | null;
  attentionRequired: boolean;
  attentionReason: string | null;
  submissionAttempts: number;
  lastError: string | null;
  totalCostCents: number | null;
  totalShippingCents: number | null;
  totalTaxCents: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShipmentRecord {
  id: string;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  status: string;
  shippedAt: string | null;
  deliveredAt: string | null;
}

export interface EmailRecord {
  id: string;
  type: string;
  category: string;
  recipient: string;
  subject: string;
  status: string;
  provider: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface AuditRecord {
  id: string;
  actorType: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  data: unknown;
  ipAddress: string | null;
  createdAt: string;
}

export interface JobRecord {
  id: string;
  type: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lastError: string | null;
  updatedAt: string;
}

export interface OrderDetailResponse {
  order: {
    id: string;
    orderNumber: string;
    mode: OrderMode;
    email: string | null;
    customerName: string | null;
    phone: string | null;
    shippingAddress: ShippingAddress | null;
    currency: string;
    subtotalCents: number;
    discountCents: number;
    shippingCents: number;
    taxCents: number;
    totalCents: number;
    refundedCents: number;
    paymentStatus: PaymentStatus;
    fulfillmentStatus: FulfillmentStatus;
    fulfillmentHoldReason: string | null;
    fulfillmentAttention: string | null;
    checkoutSessionId: string | null;
    paymentIntentId: string | null;
    paidAt: string | null;
    expiredAt: string | null;
    cancelledAt: string | null;
    internalNotes: string | null;
    createdAt: string;
    updatedAt: string;
    customerId: string | null;
    items: OrderItem[];
  };
  trackingUrl: string | null;
  payments: PaymentRecord[];
  refunds: RefundRecord[];
  fulfillmentOrders: FulfillmentOrderRecord[];
  shipments: ShipmentRecord[];
  attribution: {
    source: string | null;
    medium: string | null;
    campaign: string | null;
    content: string | null;
    term: string | null;
    referrerHost: string | null;
    landingPath: string | null;
    clickIdType: string | null;
  } | null;
  emails: EmailRecord[];
  auditLogs: AuditRecord[];
  jobs: JobRecord[];
  economics: {
    netSalesCents: number;
    productionCostCents: number | null;
    productionCostIsActual: boolean;
    shippingCostCents: number | null;
    shippingCostIsActual: boolean;
    fulfillmentTaxCents: number | null;
    processingFeeCents: number | null;
    processingFeeKnown: boolean;
    contributionCents: number | null;
    contributionConfirmed: boolean;
    refundableCents: number;
  };
}

// ---- Customers -----------------------------------------------------------------

export interface CustomerListItem {
  id: string;
  email: string;
  fullName: string | null;
  phone: string | null;
  mode: OrderMode;
  createdAt: string;
  orderCount: number;
  totalSpentCents: number;
  lastOrderAt: string | null;
}

export interface CustomerList extends Paged<CustomerListItem> {
  customers: CustomerListItem[];
}

export interface CustomerDetail {
  customer: {
    id: string;
    email: string;
    fullName: string | null;
    phone: string | null;
    mode: OrderMode;
    notes: string | null;
    acceptsMarketing?: boolean;
    createdAt: string;
  };
  orders: Array<{
    id: string;
    orderNumber: string;
    createdAt: string;
    totalCents: number;
    refundedCents: number;
    paymentStatus: PaymentStatus;
    fulfillmentStatus: FulfillmentStatus;
    currency: string;
  }>;
  totalSpentCents: number;
}

// ---- Catalog -------------------------------------------------------------------

export interface AdminProductListItem {
  id: string;
  name: string;
  slug: string;
  status: ProductStatus;
  isFeatured: boolean;
  displayOrder: number;
  collection: { id: string; name: string } | null;
  fulfillmentProvider: string;
  printifyProductId: string | null;
  syncStatus: string | null;
  lastSyncedAt: string | null;
  imageUrl: string | null;
  variantCount: number;
  purchasableCount: number;
  unavailableCount: number;
  needsPriceReview: boolean;
  priceRangeCents: [number, number] | null;
  marginRangeCents: [number, number] | null;
  isMock: boolean;
}

export interface AdminVariant {
  id: string;
  source: string;
  colorName: string;
  colorHex: string | null;
  size: string;
  sizeRank: number;
  sku: string | null;
  priceCents: number;
  currency: string;
  estimatedCostCents: number | null;
  isEnabled: boolean;
  isAvailable: boolean;
  isActive: boolean;
  needsPriceReview: boolean;
  removedAt: string | null;
  isPurchasable: boolean;
  marginCents: number | null;
}

export interface AdminImage {
  id: string;
  source: string;
  src: string;
  alt: string | null;
  view: 'front' | 'back' | 'other';
  colorName: string | null;
  isDefault: boolean;
  isHidden: boolean;
  displayOrder: number;
}

export interface AdminProduct {
  id: string;
  name: string;
  shortName: string | null;
  slug: string;
  shortDescription: string | null;
  description: string | null;
  manufacturer: string | null;
  garmentModel: string | null;
  garmentType: string | null;
  material: string | null;
  fit: string | null;
  fabricWeight: string | null;
  careInstructions: string[];
  features: string[];
  status: ProductStatus;
  isFeatured: boolean;
  displayOrder: number;
  collectionDisplayOrder: number;
  seoTitle: string | null;
  seoDescription: string | null;
  currency: string;
  fulfillmentProvider: string;
  printifyShopId: string | null;
  printifyProductId: string | null;
  externalTitle: string | null;
  lastSyncedAt: string | null;
  syncStatus: string | null;
  syncError: string | null;
  publishedAt: string | null;
  collectionId: string | null;
  variants: AdminVariant[];
  images: AdminImage[];
  collection: { id: string; name: string } | null;
}

export interface PublishCheck {
  canPublish: boolean;
  blockers: string[];
  warnings: string[];
}

export interface AdminProductResponse {
  product: AdminProduct;
  publishCheck: PublishCheck;
}

export interface AdminCollection {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  artworkUrl: string | null;
  featuredImageUrl: string | null;
  displayOrder: number;
  isPublished: boolean;
  isFeatured: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  marketingLinks: Array<{ label: string; url: string }>;
  products: Array<{ id: string; name: string; status: ProductStatus; collectionDisplayOrder: number }>;
  isHomepageFeatured: boolean;
}

export interface PrintifyShopsResponse {
  isMock: boolean;
  configuredShopId: string | null;
  shops: Array<{ id: number | string; title: string; sales_channel?: string }>;
}

export interface PrintifyProductListItem {
  id: string;
  title: string;
  enabledVariantCount: number;
  colorCount: number;
  sizeCount: number;
  imageUrl: string | null;
  costRangeCents: [number, number] | null;
  importedProductId: string | null;
  updatedAt: string | null;
}

export interface PrintifyProductList {
  shopId: string;
  isMock: boolean;
  page: number;
  lastPage: number;
  total: number;
  items: PrintifyProductListItem[];
}

// ---- Settings ------------------------------------------------------------------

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
  verified: boolean;
}

export interface PolicySetting {
  title: string;
  body: string;
  approved: boolean;
  updatedAt?: string | null;
}

export interface AllSettings {
  storefront: {
    storeName: string;
    logoUrl: string | null;
    tagline: string;
    heroHeading: string;
    heroText: string;
    utilityBarItems: string[];
    featuredCollectionId: string | null;
  };
  business: {
    legalName: string | null;
    displayAddress: string | null;
    contactEmail: string | null;
    supportPhone: string | null;
    supportHours: string | null;
    responseTime: string | null;
  };
  social: { links: Array<{ label: string; url: string }> };
  checkout: {
    displayedPaymentMethods: string[];
    allowPromotionCodes: boolean;
    collectPhone: boolean;
    salesTaxReviewed: boolean;
    checkoutSessionMinutes: number;
  };
  fulfillment: {
    paused: boolean;
    pausedReason: string | null;
    printifyShopId: string | null;
    printifySendsShippingNotifications: boolean;
    mockRequireApproval: boolean;
    mockNextSubmitOutcome: 'success' | 'reject' | 'timeout';
  };
  analytics: { ga4MeasurementId: string | null; metaPixelId: string | null; tiktokPixelId: string | null };
  pricing: { defaultSizePrices: Record<string, number>; fallbackPriceCents: number };
  garmentProfiles: GarmentProfile[];
  policies: Record<string, PolicySetting>;
}

export interface ShippingRuleRecord {
  id: string;
  name: string;
  countryCode: string;
  currency: string;
  firstItemCents: number;
  additionalItemCents: number;
  groupBy: 'provider' | 'order';
  freeShippingEnabled: boolean;
  freeShippingThresholdCents: number | null;
  estimatedProviderFirstItemCents: number | null;
  estimatedProviderAdditionalItemCents: number | null;
  estimatedDaysMin: number | null;
  estimatedDaysMax: number | null;
  isActive: boolean;
}

// ---- Integrations --------------------------------------------------------------

export interface IntegrationStatus {
  environment: string;
  payments: {
    mode: 'mock' | 'stripe';
    stripeKeyMode: 'test' | 'live' | null;
    stripeConfigured: boolean;
    webhookSecretConfigured: boolean;
    liveCheckoutEnabled: boolean;
    stripeTaxEnabled: boolean;
    checkoutAvailable: boolean;
    checkoutUnavailableReason: string | null;
    webhookUrl: string;
    lastWebhook: { receivedAt?: string; eventType?: string; status?: string; livemode?: boolean | null } | null;
  };
  printify: {
    tokenConfigured: boolean;
    catalogSource: string;
    shopIdFromEnvironment: string | null;
    shopIdFromSettings: string | null;
    webhookSecretConfigured: boolean;
    webhookUrl: string;
    lastWebhook: { receivedAt?: string; eventType?: string; status?: string; livemode?: boolean | null } | null;
    sendsShippingNotifications: boolean;
  };
  fulfillment: {
    mode: string;
    pause: PauseState;
    allowTestPayments: boolean;
    mockRequireApproval: boolean;
    mockNextSubmitOutcome: string;
  };
  email: {
    provider: string;
    activeTransport: string;
    from: string;
    ownerAlertEmailConfigured: boolean;
    lastSent: { sentAt: string; type: string } | null;
    failedCount: number;
  };
  catalogSync: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    scheduled: boolean;
    intervalMinutes: number;
  };
  jobs: { processingEnabled: boolean; pending: number; due: number; running: number; dead: number; oldestDueSeconds: number | null };
  webhooks: { failedLast7Days: number };
  devToolsEnabled: boolean;
  configWarnings: string[];
  recentErrors: Array<{ source: string; message: string; at: string | null; jobId?: string }>;
}

export interface LaunchChecklist {
  items: Array<{ key: string; label: string; status: 'ok' | 'todo' | 'warning'; detail: string }>;
  complete: boolean;
}

export interface DiagnosticResult {
  ok: boolean;
  detail: string;
  data?: unknown;
}

export interface WebhookEventRecord {
  id: string;
  provider: string;
  eventId: string;
  eventType: string;
  resourceId: string | null;
  status: string;
  livemode: boolean | null;
  attempts: number;
  error: string | null;
  receivedAt: string;
}

export interface ListResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
