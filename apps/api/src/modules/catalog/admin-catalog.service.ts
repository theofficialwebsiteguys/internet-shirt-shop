import { Op } from 'sequelize';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { Collection, OrderItem, Product, ProductImage, ProductVariant } from '../../database/models/index.js';
import { badRequest, conflict, notFound, unprocessable } from '../../utils/errors.js';
import { audit, type AuditActor } from '../admin/audit.service.js';
import { getSetting, patchSetting } from '../settings/settings.service.js';
import { assertSlug } from './printify-catalog.service.js';

/** Admin product management. Owner-managed fields only; provider fields are read-only here. */

export async function listAdminProducts() {
  const products = await Product.findAll({
    include: [
      { model: ProductVariant, as: 'variants' },
      { model: ProductImage, as: 'images' },
      { model: Collection, as: 'collection' },
    ],
    order: [['displayOrder', 'ASC'], ['createdAt', 'ASC']],
  });
  return products.map((p) => {
    const live = (p.variants ?? []).filter((v) => !v.removedAt);
    const purchasable = live.filter((v) => v.isPurchasable);
    const prices = purchasable.map((v) => v.priceCents);
    const margins = purchasable.filter((v) => v.estimatedCostCents !== null).map((v) => v.priceCents - v.estimatedCostCents!);
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      status: p.status,
      isFeatured: p.isFeatured,
      displayOrder: p.displayOrder,
      collection: p.collection ? { id: p.collection.id, name: p.collection.name } : null,
      fulfillmentProvider: p.fulfillmentProvider,
      printifyProductId: p.printifyProductId,
      syncStatus: p.syncStatus,
      lastSyncedAt: p.lastSyncedAt,
      imageUrl: (p.images ?? []).find((i) => i.isDefault && !i.isHidden)?.src ?? (p.images ?? []).find((i) => !i.isHidden)?.src ?? null,
      variantCount: live.length,
      purchasableCount: purchasable.length,
      unavailableCount: live.length - purchasable.length,
      needsPriceReview: live.some((v) => v.needsPriceReview),
      priceRangeCents: prices.length ? [Math.min(...prices), Math.max(...prices)] : null,
      marginRangeCents: margins.length ? [Math.min(...margins), Math.max(...margins)] : null,
      isMock: p.fulfillmentProvider === 'mock',
    };
  });
}

export async function getAdminProduct(id: string) {
  const product = await Product.findByPk(id, {
    include: [{ model: ProductVariant, as: 'variants' }, { model: ProductImage, as: 'images' }, { model: Collection, as: 'collection' }],
  });
  if (!product) throw notFound('Product not found.');
  const json = product.toJSON() as unknown as Record<string, unknown>;
  json['variants'] = (product.variants ?? [])
    .sort((a, b) => Number(Boolean(a.removedAt)) - Number(Boolean(b.removedAt)) || a.colorName.localeCompare(b.colorName) || a.sizeRank - b.sizeRank)
    .map((v) => ({ ...v.toJSON(), isPurchasable: v.isPurchasable, marginCents: v.estimatedCostCents === null ? null : v.priceCents - v.estimatedCostCents }));
  json['images'] = (product.images ?? []).sort((a, b) => a.displayOrder - b.displayOrder);
  return { product: json, publishCheck: await publishCheck(product) };
}

export interface ProductPatch {
  name?: string;
  shortName?: string | null;
  slug?: string;
  shortDescription?: string | null;
  description?: string | null;
  collectionId?: string | null;
  manufacturer?: string | null;
  garmentModel?: string | null;
  garmentType?: string | null;
  material?: string | null;
  fit?: string | null;
  fabricWeight?: string | null;
  careInstructions?: string[];
  features?: string[];
  isFeatured?: boolean;
  displayOrder?: number;
  collectionDisplayOrder?: number;
  seoTitle?: string | null;
  seoDescription?: string | null;
}

export async function updateProduct(id: string, patch: ProductPatch, actor: AuditActor) {
  const product = await Product.findByPk(id);
  if (!product) throw notFound('Product not found.');
  if (patch.slug !== undefined) {
    assertSlug(patch.slug);
    const clash = await Product.count({ where: { slug: patch.slug, id: { [Op.ne]: id } } });
    if (clash) throw conflict('Another product already uses that URL slug.');
  }
  if (patch.collectionId) {
    if (!(await Collection.findByPk(patch.collectionId))) throw badRequest('Collection not found.');
  }
  await product.update(patch);
  await audit(actor, 'catalog.product_updated', 'product', id, { fields: Object.keys(patch) });
  return getAdminProduct(id);
}

export async function publishCheck(product: Product) {
  const variants = await ProductVariant.findAll({ where: { productId: product.id, removedAt: null } });
  const images = await ProductImage.count({ where: { productId: product.id, isHidden: false } });
  const purchasable = variants.filter((v) => v.isPurchasable);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!product.name.trim()) blockers.push('Product name is required.');
  if (!product.description?.trim()) blockers.push('Add a product description.');
  if (purchasable.length === 0) blockers.push('At least one variant must be enabled, available, active and priced.');
  if (images === 0) blockers.push('At least one visible product image is required.');
  if (getConfig().payments.stripeKeyMode === 'live' && product.fulfillmentProvider !== 'printify') {
    blockers.push('Mock/sample products cannot be published while live payments are enabled. Import the real Printify product.');
  }
  if (product.fulfillmentProvider === 'mock') warnings.push('This product uses MOCK sample variants and images. Link it to the real Printify product before launch.');
  if (variants.some((v) => v.needsPriceReview)) warnings.push('Some variants need a price review.');
  if (purchasable.some((v) => v.estimatedCostCents !== null && v.priceCents <= v.estimatedCostCents)) warnings.push('Some variants are priced at or below production cost.');
  if (!product.collectionId) warnings.push('Not assigned to a collection.');
  if (!product.seoDescription) warnings.push('No SEO description; the short description will be used.');
  const profiles = await getSetting('garmentProfiles');
  const profile = profiles.find((p) => p.manufacturer === product.manufacturer && p.garmentModel === product.garmentModel);
  if (profile && !profile.verified) warnings.push(`Garment specifications for ${profile.manufacturer} ${profile.garmentModel} have not been verified against the Printify provider.`);
  return { canPublish: blockers.length === 0, blockers, warnings };
}

export async function setProductStatus(id: string, status: 'published' | 'draft' | 'archived', actor: AuditActor) {
  const product = await Product.findByPk(id);
  if (!product) throw notFound('Product not found.');
  if (status === 'published') {
    const check = await publishCheck(product);
    if (!check.canPublish) throw unprocessable('This product cannot be published yet.', check, 'publish_blocked');
  }
  await product.update({ status, publishedAt: status === 'published' ? product.publishedAt ?? new Date() : product.publishedAt });
  await audit(actor, `catalog.product_${status}`, 'product', id, {});
  return getAdminProduct(id);
}

const MAX_PRICE_CENTS = 100_000;

function assertPrice(cents: number) {
  if (!Number.isInteger(cents) || cents < 100 || cents > MAX_PRICE_CENTS) throw badRequest('Prices must be whole cents between $1.00 and $1,000.00.');
}

export async function updateVariants(productId: string, updates: Array<{ id: string; priceCents?: number; isActive?: boolean }>, actor: AuditActor) {
  await getSequelize().transaction(async (transaction) => {
    for (const u of updates) {
      const variant = await ProductVariant.findOne({ where: { id: u.id, productId }, transaction });
      if (!variant) throw badRequest(`Variant ${u.id} does not belong to this product.`);
      const patch: Partial<ProductVariant> = {};
      if (u.priceCents !== undefined) {
        assertPrice(u.priceCents);
        patch.priceCents = u.priceCents;
        patch.needsPriceReview = false;
      }
      if (u.isActive !== undefined) patch.isActive = u.isActive;
      await variant.update(patch, { transaction });
    }
    await audit(actor, 'catalog.variants_updated', 'product', productId, { count: updates.length }, transaction);
  });
  return getAdminProduct(productId);
}

/** Bulk price editing by size, e.g. { S: 2599, '2XL': 2899 }. Optionally saves as the default for future imports. */
export async function setPricesBySize(productId: string, prices: Record<string, number>, actor: AuditActor, saveAsDefault = false) {
  for (const cents of Object.values(prices)) assertPrice(cents);
  await getSequelize().transaction(async (transaction) => {
    for (const [size, cents] of Object.entries(prices)) {
      await ProductVariant.update({ priceCents: cents, needsPriceReview: false }, { where: { productId, size, removedAt: null }, transaction });
    }
    await audit(actor, 'catalog.prices_by_size_updated', 'product', productId, { prices, saveAsDefault }, transaction);
  });
  if (saveAsDefault) {
    const pricing = await getSetting('pricing', { fresh: true });
    await patchSetting('pricing', { defaultSizePrices: { ...pricing.defaultSizePrices, ...prices } }, { adminId: actor.id ?? null });
  }
  return getAdminProduct(productId);
}

function assertImageSrc(src: string) {
  if (!/^https:\/\/[^\s]+$/.test(src) && !/^\/assets\/[A-Za-z0-9/_\-.]+$/.test(src)) {
    throw badRequest('Image source must be an https:// URL or a storefront path under /assets/.');
  }
}

export async function addProductImage(productId: string, input: { src: string; alt?: string | null; view?: 'front' | 'back' | 'other'; colorName?: string | null }, actor: AuditActor) {
  if (!(await Product.findByPk(productId))) throw notFound('Product not found.');
  assertImageSrc(input.src);
  const max = (await ProductImage.max('displayOrder', { where: { productId } })) as number | null;
  const image = await ProductImage.create({
    productId, source: 'local', src: input.src, alt: input.alt ?? null, view: input.view ?? 'other', colorName: input.colorName ?? null,
    externalKey: null, isDefault: false, isHidden: false, displayOrder: (max ?? 0) + 1,
  });
  await audit(actor, 'catalog.image_added', 'product', productId, { imageId: image.id });
  return getAdminProduct(productId);
}

export async function updateProductImage(productId: string, imageId: string, patch: { alt?: string | null; isHidden?: boolean; isDefault?: boolean; displayOrder?: number; colorName?: string | null; view?: 'front' | 'back' | 'other' }, actor: AuditActor) {
  await getSequelize().transaction(async (transaction) => {
    const image = await ProductImage.findOne({ where: { id: imageId, productId }, transaction });
    if (!image) throw notFound('Image not found.');
    if (patch.isDefault) await ProductImage.update({ isDefault: false }, { where: { productId }, transaction });
    await image.update(patch, { transaction });
    await audit(actor, 'catalog.image_updated', 'product', productId, { imageId, fields: Object.keys(patch) }, transaction);
  });
  return getAdminProduct(productId);
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export interface CollectionInput {
  name?: string;
  slug?: string;
  description?: string | null;
  artworkUrl?: string | null;
  featuredImageUrl?: string | null;
  displayOrder?: number;
  isPublished?: boolean;
  isFeatured?: boolean;
  seoTitle?: string | null;
  seoDescription?: string | null;
  marketingLinks?: Array<{ label: string; url: string }>;
}

export async function listAdminCollections() {
  const collections = await Collection.findAll({ order: [['displayOrder', 'ASC'], ['name', 'ASC']], include: [{ model: Product, as: 'products', attributes: ['id', 'name', 'status', 'collectionDisplayOrder'] }] });
  const storefront = await getSetting('storefront');
  return collections.map((c) => ({
    ...c.toJSON(),
    products: (c.products ?? []).sort((a, b) => a.collectionDisplayOrder - b.collectionDisplayOrder),
    isHomepageFeatured: storefront.featuredCollectionId === c.id,
  }));
}

export async function createCollection(input: CollectionInput, actor: AuditActor) {
  if (!input.name?.trim()) throw badRequest('Collection name is required.');
  const slug = assertSlug(input.slug ?? input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
  if (await Collection.count({ where: { slug } })) throw conflict('Another collection already uses that slug.');
  const c = await Collection.create({
    name: input.name.trim(), slug, description: input.description ?? null, artworkUrl: input.artworkUrl ?? null,
    featuredImageUrl: input.featuredImageUrl ?? null, displayOrder: input.displayOrder ?? 0, isPublished: input.isPublished ?? false,
    isFeatured: input.isFeatured ?? false, seoTitle: input.seoTitle ?? null, seoDescription: input.seoDescription ?? null,
    marketingLinks: input.marketingLinks ?? [],
  });
  await audit(actor, 'catalog.collection_created', 'collection', c.id, { slug });
  return c;
}

export async function updateCollection(id: string, input: CollectionInput, actor: AuditActor) {
  const c = await Collection.findByPk(id);
  if (!c) throw notFound('Collection not found.');
  if (input.slug) {
    assertSlug(input.slug);
    if (await Collection.count({ where: { slug: input.slug, id: { [Op.ne]: id } } })) throw conflict('Another collection already uses that slug.');
  }
  await c.update(input);
  await audit(actor, 'catalog.collection_updated', 'collection', id, { fields: Object.keys(input) });
  return c;
}

/** Assign products to a collection in the given display order. */
export async function setCollectionProducts(id: string, productIds: string[], actor: AuditActor) {
  const c = await Collection.findByPk(id);
  if (!c) throw notFound('Collection not found.');
  await getSequelize().transaction(async (transaction) => {
    await Product.update({ collectionId: null }, { where: { collectionId: id, id: { [Op.notIn]: productIds.length ? productIds : ['00000000-0000-0000-0000-000000000000'] } }, transaction });
    for (const [index, productId] of productIds.entries()) {
      const [n] = await Product.update({ collectionId: id, collectionDisplayOrder: index }, { where: { id: productId }, transaction });
      if (n === 0) throw badRequest(`Product ${productId} not found.`);
    }
    await audit(actor, 'catalog.collection_products_set', 'collection', id, { count: productIds.length }, transaction);
  });
  return listAdminCollections();
}

export async function setHomepageFeaturedCollection(id: string | null, actor: AuditActor) {
  if (id && !(await Collection.findByPk(id))) throw notFound('Collection not found.');
  await patchSetting('storefront', { featuredCollectionId: id }, { adminId: actor.id ?? null });
  await audit(actor, 'catalog.featured_collection_set', 'collection', id, {});
}

export async function deleteCollection(id: string, actor: AuditActor) {
  const c = await Collection.findByPk(id);
  if (!c) throw notFound('Collection not found.');
  const sold = await OrderItem.count({ include: [{ model: (await import('../../database/models/index.js')).Order, as: 'order', required: true }], where: { productId: { [Op.in]: (await Product.findAll({ where: { collectionId: id }, attributes: ['id'] })).map((p) => p.id) } } });
  if (sold > 0) throw conflict('This collection has products with order history. Unpublish it instead of deleting.');
  await Product.update({ collectionId: null }, { where: { collectionId: id } });
  await c.destroy();
  await audit(actor, 'catalog.collection_deleted', 'collection', id, {});
}
