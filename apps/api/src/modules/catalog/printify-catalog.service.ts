import { Op } from 'sequelize';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { Product, ProductImage, ProductVariant } from '../../database/models/index.js';
import { MOCK_SHOP } from '../../integrations/printify/mock-data.js';
import { PrintifyApiError, type PrintifyCatalogApi } from '../../integrations/printify/printify.client.js';
import { mapPrintifyProduct, type MappedProduct } from '../../integrations/printify/printify.mapper.js';
import type { PrintifyProduct } from '../../integrations/printify/printify.types.js';
import { getPrintifyCatalog } from '../../integrations/registry.js';
import { badRequest, conflict, errorMessage, notFound, unprocessable } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { audit, SYSTEM_ACTOR, type AuditActor } from '../admin/audit.service.js';
import { alertOwner } from '../notifications/notification.service.js';
import { getSetting, patchSetting } from '../settings/settings.service.js';

/**
 * Printify catalog import and reconciliation.
 *
 * Authority split (enforced here):
 *  - Printify owns: variant mappings, enabled/available flags, production cost, SKU, mockups, provider ids.
 *  - The website owns: titles, descriptions, slugs, retail prices, collection, SEO, status, featured, ordering.
 * Sync never overwrites website-owned fields. Variants that disappear are retired (not deleted) so
 * historical orders keep their references.
 */

export async function resolvePrintifyShopId(catalog: PrintifyCatalogApi = getPrintifyCatalog()): Promise<string> {
  const config = getConfig();
  if (config.printify.shopId) return config.printify.shopId;
  const settings = await getSetting('fulfillment');
  if (settings.printifyShopId) return settings.printifyShopId;
  if (catalog.isMock) return String(MOCK_SHOP.id);
  throw unprocessable('No Printify shop selected. Set PRINTIFY_SHOP_ID or choose a shop in Admin > Integrations.', undefined, 'printify_shop_not_selected');
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 150) || 'product';
}

async function uniqueSlug(base: string): Promise<string> {
  let slug = slugify(base);
  for (let i = 2; await Product.count({ where: { slug } }); i++) slug = `${slugify(base)}-${i}`;
  return slug;
}

export function stripHtml(html: string | null): string | null {
  if (!html) return null;
  const text = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || null;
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

/** Admin: browse the connected Printify shop's saved products. */
export async function listPrintifyProducts(page = 1): Promise<{ shopId: string; isMock: boolean; page: number; lastPage: number; total: number; items: PrintifyProductListItem[] }> {
  const catalog = getPrintifyCatalog();
  const shopId = await resolvePrintifyShopId(catalog);
  const res = await catalog.listProducts(shopId, page, 50);
  const imported = await Product.findAll({
    where: { printifyShopId: shopId, printifyProductId: { [Op.in]: res.data.map((p) => p.id) } },
    attributes: ['id', 'printifyProductId'],
  });
  const importedMap = new Map(imported.map((p) => [p.printifyProductId, p.id]));
  return {
    shopId,
    isMock: catalog.isMock,
    page: res.current_page,
    lastPage: res.last_page,
    total: res.total,
    items: res.data.map((p) => summarizePrintifyProduct(p, importedMap.get(p.id) ?? null)),
  };
}

function summarizePrintifyProduct(p: PrintifyProduct, importedProductId: string | null): PrintifyProductListItem {
  const mapped = mapPrintifyProduct(p, { enabledOnly: true });
  const costs = mapped.variants.map((v) => v.costCents).filter((c): c is number => c !== null);
  return {
    id: p.id,
    title: p.title,
    enabledVariantCount: mapped.variants.length,
    colorCount: new Set(mapped.variants.map((v) => v.colorName)).size,
    sizeCount: new Set(mapped.variants.map((v) => v.size)).size,
    imageUrl: mapped.images.find((i) => i.isDefault)?.src ?? mapped.images[0]?.src ?? null,
    costRangeCents: costs.length ? [Math.min(...costs), Math.max(...costs)] : null,
    importedProductId,
    updatedAt: p.updated_at ?? null,
  };
}

/** Admin: inspect one Printify product's enabled variants, costs and mockups before importing. */
export async function previewPrintifyProduct(printifyProductId: string): Promise<MappedProduct & { shopId: string; isMock: boolean; suggestedPrices: Record<string, number> }> {
  const catalog = getPrintifyCatalog();
  const shopId = await resolvePrintifyShopId(catalog);
  const product = await catalog.getProduct(shopId, printifyProductId);
  const pricing = await getSetting('pricing');
  return { ...mapPrintifyProduct(product, { enabledOnly: true }), shopId, isMock: catalog.isMock, suggestedPrices: pricing.defaultSizePrices };
}

export interface ImportInput {
  printifyProductId: string;
  collectionId?: string | null;
  garmentProfileKey?: string | null;
  /** Attach the Printify mapping to an existing local product (e.g. a seeded draft) instead of creating one. */
  targetProductId?: string | null;
  name?: string | null;
  slug?: string | null;
}

export async function importPrintifyProduct(input: ImportInput, actor: AuditActor): Promise<{ productId: string; warnings: string[] }> {
  const catalog = getPrintifyCatalog();
  const shopId = await resolvePrintifyShopId(catalog);
  let raw: PrintifyProduct;
  try {
    raw = await catalog.getProduct(shopId, input.printifyProductId);
  } catch (err) {
    if (err instanceof PrintifyApiError && err.status === 404) throw notFound('Printify product not found in the selected shop.');
    throw err;
  }
  const mapped = mapPrintifyProduct(raw, { enabledOnly: true });
  if (mapped.variants.length === 0) {
    throw unprocessable('This Printify product has no enabled variants. Enable colors/sizes in Printify first.');
  }
  const existing = await Product.findOne({ where: { printifyShopId: shopId, printifyProductId: raw.id } });
  if (existing && existing.id !== input.targetProductId) {
    throw conflict('This Printify product is already imported.', { productId: existing.id }, 'already_imported');
  }

  const isMockSource = catalog.isMock;
  const provider = isMockSource ? 'mock' : 'printify';
  const pricing = await getSetting('pricing');
  const profiles = await getSetting('garmentProfiles');
  const profile = profiles.find((p) => p.key === (input.garmentProfileKey ?? 'comfort-colors-1717')) ?? null;
  const now = new Date();

  const productId = await getSequelize().transaction(async (transaction) => {
    let product: Product;
    if (input.targetProductId) {
      const target = await Product.findByPk(input.targetProductId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!target) throw notFound('Target product not found.');
      if (target.printifyProductId === raw.id) {
        throw conflict('The target product is already linked to this Printify product. Use "Sync with Printify" instead.', { productId: target.id }, 'already_imported');
      }
      if (target.printifyProductId && target.fulfillmentProvider === 'printify') {
        throw conflict('The target product is already linked to a different Printify product.');
      }
      // Retire the target's previous (e.g. mock) variants; keep rows for order history.
      await ProductVariant.update(
        { removedAt: now, isActive: false },
        { where: { productId: target.id, removedAt: null }, transaction },
      );
      await ProductImage.update({ isHidden: true }, { where: { productId: target.id, source: { [Op.in]: ['mock', 'printify'] } }, transaction });
      product = await target.update(
        {
          fulfillmentProvider: provider,
          printifyShopId: shopId,
          printifyProductId: raw.id,
          printProviderId: raw.print_provider_id || null,
          blueprintId: raw.blueprint_id || null,
          externalTitle: raw.title.slice(0, 500),
          externalUpdatedAt: mapped.updatedAt,
          lastSyncedAt: now,
          syncStatus: 'ok',
          syncError: null,
        },
        { transaction },
      );
    } else {
      const name = (input.name ?? raw.title).trim().slice(0, 200);
      product = await Product.create(
        {
          name,
          shortName: null,
          slug: input.slug ? slugify(input.slug) : await uniqueSlug(name),
          shortDescription: null,
          description: stripHtml(raw.description ?? null),
          collectionId: input.collectionId ?? null,
          manufacturer: profile?.manufacturer ?? null,
          garmentModel: profile?.garmentModel ?? null,
          garmentType: profile?.garmentType ?? null,
          material: profile?.material ?? null,
          fit: profile?.fit ?? null,
          fabricWeight: profile?.fabricWeight ?? null,
          careInstructions: profile?.careInstructions ?? [],
          features: profile?.features ?? [],
          status: 'draft',
          seoTitle: null,
          seoDescription: null,
          fulfillmentProvider: provider,
          printifyShopId: shopId,
          printifyProductId: raw.id,
          printProviderId: raw.print_provider_id || null,
          blueprintId: raw.blueprint_id || null,
          externalTitle: raw.title.slice(0, 500),
          externalUpdatedAt: mapped.updatedAt,
          lastSyncedAt: now,
          syncStatus: 'ok',
          syncError: null,
          publishedAt: null,
        },
        { transaction },
      );
    }

    for (const v of mapped.variants) {
      await ProductVariant.create(
        {
          productId: product.id,
          source: provider,
          colorName: v.colorName,
          colorHex: v.colorHex,
          size: v.size,
          sizeRank: v.sizeRank,
          sku: v.sku,
          priceCents: pricing.defaultSizePrices[v.size] ?? pricing.fallbackPriceCents,
          estimatedCostCents: v.costCents,
          printifyShopId: shopId,
          externalProductId: raw.id,
          externalVariantId: v.externalVariantId,
          printProviderId: raw.print_provider_id || null,
          isEnabled: v.isEnabled,
          isAvailable: v.isAvailable,
          isActive: true,
          needsPriceReview: !(v.size in pricing.defaultSizePrices),
          weightGrams: v.weightGrams,
          removedAt: null,
          lastSyncedAt: now,
        },
        { transaction },
      );
    }
    await upsertImages(product.id, provider, mapped, transaction);
    await audit(actor, 'catalog.product_imported', 'product', product.id, {
      printifyProductId: raw.id, shopId, variants: mapped.variants.length, images: mapped.images.length, mock: isMockSource,
    }, transaction);
    return product.id;
  });
  return { productId, warnings: mapped.warnings };
}

async function upsertImages(productId: string, provider: 'printify' | 'mock', mapped: MappedProduct, transaction: import('sequelize').Transaction) {
  const existing = await ProductImage.findAll({ where: { productId }, transaction });
  const byKey = new Map(existing.filter((i) => i.externalKey).map((i) => [i.externalKey!, i]));
  const seen = new Set<string>();
  for (const img of mapped.images) {
    seen.add(img.externalKey);
    const row = byKey.get(img.externalKey);
    if (row) {
      // Provider-owned fields only. Owner-set alt text, ordering and hidden flags are preserved.
      await row.update({ src: img.src, view: img.view, colorName: img.colorName, externalVariantIds: img.externalVariantIds, isDefault: img.isDefault }, { transaction });
    } else {
      await ProductImage.create(
        {
          productId,
          source: provider,
          src: img.src,
          alt: null,
          view: img.view,
          colorName: img.colorName,
          externalVariantIds: img.externalVariantIds,
          externalKey: img.externalKey,
          isDefault: img.isDefault,
          isHidden: false,
          displayOrder: img.position,
        },
        { transaction },
      );
    }
  }
  for (const row of existing) {
    if (row.source === provider && row.externalKey && !seen.has(row.externalKey) && !row.isHidden) {
      await row.update({ isHidden: true }, { transaction });
    }
  }
}

export interface SyncResult {
  productId: string;
  status: 'ok' | 'missing' | 'error' | 'skipped';
  updatedVariants: number;
  newVariants: number;
  retiredVariants: number;
  message?: string;
}

/** Reconcile one imported product with Printify. Never touches website-owned fields. */
export async function syncPrintifyProduct(productId: string, catalog: PrintifyCatalogApi = getPrintifyCatalog()): Promise<SyncResult> {
  const product = await Product.findByPk(productId);
  if (!product || !product.printifyProductId || !product.printifyShopId) {
    return { productId, status: 'skipped', updatedVariants: 0, newVariants: 0, retiredVariants: 0, message: 'Not linked to Printify.' };
  }
  if (product.fulfillmentProvider === 'printify' && catalog.isMock) {
    return { productId, status: 'skipped', updatedVariants: 0, newVariants: 0, retiredVariants: 0, message: 'Real Printify product but no API token configured.' };
  }
  if (product.fulfillmentProvider === 'mock' && !catalog.isMock && product.printifyProductId.startsWith('MOCK-')) {
    return { productId, status: 'skipped', updatedVariants: 0, newVariants: 0, retiredVariants: 0, message: 'Mock product; not synchronized with the real API.' };
  }

  let raw: PrintifyProduct;
  try {
    raw = await catalog.getProduct(product.printifyShopId, product.printifyProductId);
  } catch (err) {
    const missing = (err instanceof PrintifyApiError && err.status === 404) || (err as { status?: number }).status === 404;
    if (missing) {
      await getSequelize().transaction(async (transaction) => {
        await product.update({ syncStatus: 'missing', syncError: 'Product no longer exists in Printify.', lastSyncedAt: new Date() }, { transaction });
        // Prevent new purchases of something that can no longer be fulfilled.
        await ProductVariant.update({ isAvailable: false }, { where: { productId: product.id }, transaction });
      });
      await alertOwner(`catalog-missing:${product.id}`, 'Printify product missing', `"${product.name}" was not found in Printify. Its variants were marked unavailable so new orders cannot be placed.`, { adminPath: `/admin/products/${product.id}` });
      return { productId, status: 'missing', updatedVariants: 0, newVariants: 0, retiredVariants: 0 };
    }
    await product.update({ syncStatus: 'error', syncError: errorMessage(err).slice(0, 1000) });
    throw err;
  }

  // Map ALL variants (including disabled) so disabling in Printify is reflected locally.
  const mapped = mapPrintifyProduct(raw, { enabledOnly: false });
  const pricing = await getSetting('pricing');
  const now = new Date();
  const result: SyncResult = { productId, status: 'ok', updatedVariants: 0, newVariants: 0, retiredVariants: 0 };

  await getSequelize().transaction(async (transaction) => {
    const locals = await ProductVariant.findAll({ where: { productId: product.id, externalProductId: raw.id }, transaction });
    const byExternal = new Map(locals.filter((v) => v.externalVariantId).map((v) => [v.externalVariantId!, v]));
    const seen = new Set<string>();

    for (const v of mapped.variants) {
      seen.add(v.externalVariantId);
      const local = byExternal.get(v.externalVariantId);
      if (local) {
        await local.update(
          {
            // Provider-authoritative fields only; priceCents and isActive are owner-managed.
            sku: v.sku,
            colorHex: v.colorHex ?? local.colorHex,
            estimatedCostCents: v.costCents,
            isEnabled: v.isEnabled,
            isAvailable: v.isAvailable,
            weightGrams: v.weightGrams,
            removedAt: null,
            lastSyncedAt: now,
          },
          { transaction },
        );
        result.updatedVariants++;
      } else if (v.isEnabled) {
        // Newly enabled in Printify: add at the owner's default price for the size, flagged for review.
        const clash = await ProductVariant.findOne({ where: { productId: product.id, colorName: v.colorName, size: v.size, removedAt: null }, transaction });
        if (clash) await clash.update({ removedAt: now, isActive: false }, { transaction });
        await ProductVariant.create(
          {
            productId: product.id,
            source: product.fulfillmentProvider,
            colorName: v.colorName,
            colorHex: v.colorHex,
            size: v.size,
            sizeRank: v.sizeRank,
            sku: v.sku,
            priceCents: pricing.defaultSizePrices[v.size] ?? pricing.fallbackPriceCents,
            estimatedCostCents: v.costCents,
            printifyShopId: product.printifyShopId,
            externalProductId: raw.id,
            externalVariantId: v.externalVariantId,
            printProviderId: raw.print_provider_id || null,
            isEnabled: true,
            isAvailable: v.isAvailable,
            isActive: true,
            needsPriceReview: true,
            weightGrams: v.weightGrams,
            removedAt: null,
            lastSyncedAt: now,
          },
          { transaction },
        );
        result.newVariants++;
      }
    }
    for (const local of locals) {
      if (local.externalVariantId && !seen.has(local.externalVariantId) && !local.removedAt) {
        await local.update({ removedAt: now, isAvailable: false, lastSyncedAt: now }, { transaction });
        result.retiredVariants++;
      }
    }
    await upsertImages(product.id, product.fulfillmentProvider, { ...mapped, images: mapPrintifyProduct(raw, { enabledOnly: true }).images }, transaction);
    await product.update(
      {
        externalTitle: raw.title.slice(0, 500),
        externalUpdatedAt: mapped.updatedAt,
        printProviderId: raw.print_provider_id || product.printProviderId,
        lastSyncedAt: now,
        syncStatus: 'ok',
        syncError: mapped.warnings.length ? mapped.warnings.join(' ').slice(0, 1000) : null,
      },
      { transaction },
    );
  });
  return result;
}

/** Scheduled/manual synchronization of every linked product. */
export async function syncAllPrintifyProducts(onProgress?: () => Promise<void>): Promise<{ results: SyncResult[] }> {
  const startedAt = new Date().toISOString();
  await patchSetting('catalogSync', { lastAttemptAt: startedAt });
  const catalog = getPrintifyCatalog();
  const products = await Product.findAll({ where: { printifyProductId: { [Op.ne]: null } }, attributes: ['id'] });
  const results: SyncResult[] = [];
  const errors: string[] = [];
  for (const p of products) {
    try {
      results.push(await syncPrintifyProduct(p.id, catalog));
    } catch (err) {
      errors.push(`${p.id}: ${errorMessage(err)}`);
      results.push({ productId: p.id, status: 'error', updatedVariants: 0, newVariants: 0, retiredVariants: 0, message: errorMessage(err) });
    }
    if (onProgress) await onProgress();
  }
  const summary = {
    products: results.length,
    ok: results.filter((r) => r.status === 'ok').length,
    errors: errors.length,
    newVariants: results.reduce((s, r) => s + r.newVariants, 0),
    retiredVariants: results.reduce((s, r) => s + r.retiredVariants, 0),
  };
  if (errors.length) {
    await patchSetting('catalogSync', { lastError: errors.join('\n').slice(0, 4000), lastResult: summary });
    await alertOwner(`catalog-sync-failed:${startedAt.slice(0, 13)}`, 'Catalog synchronization failed', `${errors.length} product(s) failed to synchronize:\n${errors.slice(0, 10).join('\n')}`, { adminPath: '/admin/integrations' });
    logger.error('Catalog sync completed with errors', { errors: errors.length });
  } else {
    await patchSetting('catalogSync', { lastSuccessAt: new Date().toISOString(), lastError: null, lastResult: summary });
  }
  await audit(SYSTEM_ACTOR, 'catalog.sync_completed', 'catalog', null, summary);
  return { results };
}

export function assertSlug(slug: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw badRequest('Slugs may contain lowercase letters, numbers and single hyphens.');
  return slug;
}
