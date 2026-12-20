import { z } from 'zod';
import { ShippingRule } from '../../database/models/index.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { audit, type AuditActor } from '../admin/audit.service.js';
import { POLICY_KEYS } from './public-settings.js';
import type { SettingsKey, SettingsMap } from './settings.defaults.js';
import { getSetting, patchSetting, setSetting } from './settings.service.js';

/** Owner-editable settings with strict validation. Internal keys (catalogSync) are read-only. */

const nullableText = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v === '' ? null : v));
const httpsUrl = z.string().trim().max(500).regex(/^https:\/\/\S+$/, 'Must be an https:// URL');
const assetOrHttps = z.string().trim().max(500).regex(/^(https:\/\/\S+|\/assets\/[A-Za-z0-9/_\-.]+)$/, 'Must be an https:// URL or /assets/ path');
const cents = z.number().int().min(0).max(100_000);

const schemas = {
  storefront: z.object({
    storeName: z.string().trim().min(1).max(80),
    logoUrl: assetOrHttps.nullable(),
    tagline: z.string().trim().max(160),
    heroHeading: z.string().trim().max(120),
    heroText: z.string().trim().max(400),
    utilityBarItems: z.array(z.string().trim().min(1).max(80)).max(4),
    featuredCollectionId: z.uuid().nullable(),
  }).partial(),
  business: z.object({
    legalName: nullableText(160),
    displayAddress: nullableText(300),
    contactEmail: z.string().trim().toLowerCase().max(254).pipe(z.email()).nullable(),
    supportPhone: nullableText(40),
    supportHours: nullableText(160),
    responseTime: nullableText(160),
  }).partial(),
  social: z.object({ links: z.array(z.object({ label: z.string().trim().min(1).max(40), url: httpsUrl })).max(8) }).partial(),
  checkout: z.object({
    displayedPaymentMethods: z.array(z.string().trim().min(1).max(40)).max(10),
    allowPromotionCodes: z.boolean(),
    collectPhone: z.boolean(),
    salesTaxReviewed: z.boolean(),
    checkoutSessionMinutes: z.number().int().min(30).max(1440),
  }).partial(),
  fulfillment: z.object({
    printifyShopId: z.string().regex(/^\d{1,20}$/).nullable(),
    printifySendsShippingNotifications: z.boolean(),
    mockRequireApproval: z.boolean(),
    mockNextSubmitOutcome: z.enum(['success', 'reject', 'timeout']),
  }).partial(), // pause is changed through its own audited endpoint
  analytics: z.object({
    ga4MeasurementId: z.string().trim().regex(/^G-[A-Z0-9]{4,20}$/, 'Expected a GA4 id like G-XXXXXXX').nullable(),
    metaPixelId: z.string().trim().regex(/^\d{6,20}$/, 'Expected a numeric Meta Pixel id').nullable(),
    tiktokPixelId: z.string().trim().regex(/^[A-Z0-9]{10,30}$/, 'Expected a TikTok Pixel id').nullable(),
  }).partial(),
  pricing: z.object({
    defaultSizePrices: z.record(z.string().max(10), cents.min(100)),
    fallbackPriceCents: cents.min(100),
  }).partial(),
  garmentProfiles: z.array(z.object({
    key: z.string().regex(/^[a-z0-9-]{2,60}$/),
    manufacturer: z.string().trim().min(1).max(80),
    garmentModel: z.string().trim().min(1).max(40),
    garmentType: z.string().trim().max(80),
    material: z.string().trim().max(200),
    fit: z.string().trim().max(200),
    fabricWeight: z.string().trim().max(120),
    careInstructions: z.array(z.string().trim().min(1).max(200)).max(12),
    features: z.array(z.string().trim().min(1).max(200)).max(12),
    summary: z.string().trim().max(1000),
    sizeChart: z.array(z.object({ size: z.string().max(10), widthIn: nullableText(10), lengthIn: nullableText(10), sleeveIn: nullableText(10) })).max(12),
    verified: z.boolean(),
  })).max(20),
  // partialRecord: the admin saves one page at a time; z.record would demand every key.
  policies: z.partialRecord(z.enum(POLICY_KEYS), z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(30_000),
    approved: z.boolean(),
  })),
} as const;

export type EditableSettingsKey = keyof typeof schemas;
export const EDITABLE_SETTINGS = Object.keys(schemas) as EditableSettingsKey[];

export async function getAllSettings(): Promise<Partial<SettingsMap>> {
  const keys: SettingsKey[] = [...EDITABLE_SETTINGS, 'catalogSync'];
  const entries = await Promise.all(keys.map(async (k) => [k, await getSetting(k, { fresh: true })] as const));
  return Object.fromEntries(entries) as Partial<SettingsMap>;
}

export async function updateSettings(key: string, value: unknown, actor: AuditActor): Promise<unknown> {
  if (!(EDITABLE_SETTINGS as string[]).includes(key)) throw notFound('Unknown or read-only setting.');
  const k = key as EditableSettingsKey;
  const result = schemas[k].safeParse(value);
  if (!result.success) {
    throw badRequest('Please check the highlighted fields.', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), 'validation_error');
  }
  const opts = { adminId: actor.id ?? null };
  let saved: unknown;
  if (k === 'garmentProfiles') {
    saved = await setSetting('garmentProfiles', result.data as SettingsMap['garmentProfiles'], opts);
  } else if (k === 'policies') {
    const current = await getSetting('policies', { fresh: true });
    const next = { ...current };
    for (const [pk, page] of Object.entries(result.data as Record<string, { title: string; body: string; approved: boolean }>)) {
      next[pk] = { ...page, updatedAt: new Date().toISOString() };
    }
    saved = await setSetting('policies', next, opts);
  } else {
    saved = await patchSetting(k, result.data as Partial<SettingsMap[typeof k]>, opts);
  }
  await audit(actor, 'settings.updated', 'setting', k, { fields: Array.isArray(result.data) ? ['(list)'] : Object.keys(result.data as object) });
  return saved;
}

// ---------------------------------------------------------------------------
// Shipping rules
// ---------------------------------------------------------------------------

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  firstItemCents: cents,
  additionalItemCents: cents,
  groupBy: z.enum(['provider', 'order']),
  freeShippingEnabled: z.boolean(),
  freeShippingThresholdCents: cents.nullable(),
  estimatedProviderFirstItemCents: cents.nullable(),
  estimatedProviderAdditionalItemCents: cents.nullable(),
  estimatedDaysMin: z.number().int().min(1).max(60).nullable(),
  estimatedDaysMax: z.number().int().min(1).max(90).nullable(),
}).partial();

export async function listShippingRules() {
  return ShippingRule.findAll({ order: [['countryCode', 'ASC'], ['createdAt', 'ASC']] });
}

export async function updateShippingRule(id: string, input: unknown, actor: AuditActor) {
  const rule = await ShippingRule.findByPk(id);
  if (!rule) throw notFound('Shipping rule not found.');
  const result = ruleSchema.safeParse(input);
  if (!result.success) throw badRequest('Please check the highlighted fields.', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), 'validation_error');
  const data = result.data;
  const freeEnabled = data.freeShippingEnabled ?? rule.freeShippingEnabled;
  const threshold = data.freeShippingThresholdCents === undefined ? rule.freeShippingThresholdCents : data.freeShippingThresholdCents;
  if (freeEnabled && (threshold === null || threshold <= 0)) throw badRequest('Set a free-shipping threshold before enabling free shipping.');
  const min = data.estimatedDaysMin === undefined ? rule.estimatedDaysMin : data.estimatedDaysMin;
  const max = data.estimatedDaysMax === undefined ? rule.estimatedDaysMax : data.estimatedDaysMax;
  if (min !== null && max !== null && min > max) throw badRequest('Minimum delivery days cannot exceed the maximum.');
  const before = rule.toJSON();
  await rule.update(data);
  await audit(actor, 'shipping.rule_updated', 'shipping_rule', id, { before: pick(before, Object.keys(data)), after: data });
  return rule;
}

function pick(obj: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}
