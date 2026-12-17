import { Op } from 'sequelize';
import type {
  CollectionDetail,
  CollectionSummary,
  ColorOption,
  ProductDetail,
  ProductImageDto,
  ProductSummary,
  VariantDto,
} from '@iss/shared-types';
import { Collection, Product, ProductImage, ProductVariant } from '../../database/models/index.js';
import { notFound } from '../../utils/errors.js';

/**
 * Public catalog, served entirely from the local database (never a live Printify call per page view).
 * Only published products with at least one purchasable variant are listed.
 */

const includeAll = [
  { model: ProductVariant, as: 'variants', required: false },
  { model: ProductImage, as: 'images', required: false },
  { model: Collection, as: 'collection', required: false },
];

export function purchasableVariants(product: Product): ProductVariant[] {
  return (product.variants ?? []).filter((v) => v.isPurchasable);
}

function visibleImages(product: Product): ProductImage[] {
  return (product.images ?? [])
    .filter((i) => !i.isHidden)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.displayOrder - b.displayOrder || a.view.localeCompare(b.view));
}

function altText(product: Product, img: ProductImage): string {
  if (img.alt) return img.alt;
  const garment = [product.manufacturer, product.garmentModel].filter(Boolean).join(' ');
  const view = img.view === 'back' ? 'back view' : img.view === 'front' ? 'front view' : 'detail view';
  return `${product.name}${img.colorName ? ` in ${img.colorName}` : ''}, ${view}${garment ? ` (${garment} T-shirt)` : ''}`;
}

function colorOptions(product: Product, variants: ProductVariant[], images: ProductImage[]): ColorOption[] {
  const seen = new Map<string, ColorOption>();
  const ordered = [...variants].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.colorName.localeCompare(b.colorName));
  for (const v of ordered) {
    if (seen.has(v.colorName)) continue;
    const img = images.find((i) => i.colorName === v.colorName && i.view === 'front') ?? images.find((i) => i.colorName === v.colorName);
    seen.set(v.colorName, { name: v.colorName, hex: v.colorHex, imageUrl: img?.src ?? null });
  }
  return [...seen.values()];
}

function isMockProduct(product: Product): boolean {
  return product.fulfillmentProvider === 'mock' || (product.variants ?? []).some((v) => v.source === 'mock' && !v.removedAt);
}

export function toProductSummary(product: Product): ProductSummary | null {
  const variants = purchasableVariants(product);
  if (variants.length === 0) return null;
  const images = visibleImages(product);
  const prices = variants.map((v) => v.priceCents);
  const primary = images.find((i) => i.isDefault) ?? images.find((i) => i.view === 'front') ?? images[0];
  const sizes = [...new Map(variants.sort((a, b) => a.sizeRank - b.sizeRank).map((v) => [v.size, v.size])).values()];
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    shortName: product.shortName,
    collection: product.collection && product.collection.isPublished ? { slug: product.collection.slug, name: product.collection.name } : null,
    manufacturer: product.manufacturer,
    garmentModel: product.garmentModel,
    garmentType: product.garmentType,
    shortDescription: product.shortDescription,
    priceFromCents: Math.min(...prices),
    priceToCents: Math.max(...prices),
    currency: product.currency,
    colors: colorOptions(product, variants, images),
    sizes,
    imageUrl: primary?.src ?? null,
    imageAlt: primary ? altText(product, primary) : product.name,
    isMock: isMockProduct(product),
  };
}

export function toProductDetail(product: Product): ProductDetail | null {
  const summary = toProductSummary(product);
  if (!summary) return null;
  // Show every active, provider-enabled variant so the UI can display "unavailable" states,
  // but only purchasable ones are marked available.
  const listed = (product.variants ?? []).filter((v) => v.isActive && v.isEnabled && !v.removedAt);
  const variants: VariantDto[] = listed
    .sort((a, b) => a.sizeRank - b.sizeRank || a.colorName.localeCompare(b.colorName))
    .map((v) => ({ id: v.id, color: v.colorName, colorHex: v.colorHex, size: v.size, priceCents: v.priceCents, available: v.isPurchasable }));
  const images: ProductImageDto[] = visibleImages(product).map((i) => ({
    id: i.id, src: i.src, alt: altText(product, i), view: i.view, color: i.colorName,
  }));
  return {
    ...summary,
    description: product.description,
    material: product.material,
    fit: product.fit,
    fabricWeight: product.fabricWeight,
    careInstructions: product.careInstructions ?? [],
    features: product.features ?? [],
    variants,
    images,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
  };
}

export async function listPublishedProducts(filter: { collectionSlug?: string; featured?: boolean; color?: string; size?: string } = {}): Promise<ProductSummary[]> {
  const where: Record<string, unknown> = { status: 'published' };
  if (filter.featured) where['isFeatured'] = true;
  const products = await Product.findAll({
    where,
    include: includeAll,
    order: [['displayOrder', 'ASC'], ['name', 'ASC']],
  });
  return products
    .filter((p) => !filter.collectionSlug || (p.collection?.slug === filter.collectionSlug && p.collection.isPublished))
    .map(toProductSummary)
    .filter((s): s is ProductSummary => s !== null)
    .filter((s) => !filter.color || s.colors.some((c) => c.name.toLowerCase() === filter.color!.toLowerCase()))
    .filter((s) => !filter.size || s.sizes.some((sz) => sz.toLowerCase() === filter.size!.toLowerCase()));
}

export async function getPublishedProduct(slug: string): Promise<ProductDetail> {
  const product = await Product.findOne({ where: { slug, status: 'published' }, include: includeAll });
  const detail = product ? toProductDetail(product) : null;
  if (!detail) throw notFound('Product not found.');
  return detail;
}

/** Admin preview of a draft or published product, bypassing publication status. */
export async function getProductPreview(id: string): Promise<ProductDetail> {
  const product = await Product.findByPk(id, { include: includeAll });
  if (!product) throw notFound('Product not found.');
  const detail = toProductDetail(product);
  if (!detail) throw notFound('This product has no purchasable variants yet, so it cannot be previewed.');
  return detail;
}

async function collectionSummary(c: Collection, products: ProductSummary[]): Promise<CollectionSummary> {
  return {
    id: c.id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    featuredImageUrl: c.featuredImageUrl ?? products[0]?.imageUrl ?? null,
    artworkUrl: c.artworkUrl,
    productCount: products.length,
    marketingLinks: c.marketingLinks ?? [],
  };
}

export async function listPublishedCollections(): Promise<CollectionSummary[]> {
  const collections = await Collection.findAll({ where: { isPublished: true }, order: [['displayOrder', 'ASC'], ['name', 'ASC']] });
  const products = await listPublishedProducts();
  const out: CollectionSummary[] = [];
  for (const c of collections) {
    const own = products.filter((p) => p.collection?.slug === c.slug);
    if (own.length === 0) continue; // never show empty collections
    out.push(await collectionSummary(c, own));
  }
  return out;
}

export async function getPublishedCollection(slug: string): Promise<CollectionDetail> {
  const c = await Collection.findOne({ where: { slug, isPublished: true } });
  if (!c) throw notFound('Collection not found.');
  const productRows = await Product.findAll({
    where: { status: 'published', collectionId: c.id },
    include: includeAll,
    order: [['collectionDisplayOrder', 'ASC'], ['displayOrder', 'ASC'], ['name', 'ASC']],
  });
  const products = productRows.map(toProductSummary).filter((p): p is ProductSummary => p !== null);
  return { ...(await collectionSummary(c, products)), products, seoTitle: c.seoTitle, seoDescription: c.seoDescription };
}

export async function catalogHasMockData(): Promise<boolean> {
  const count = await Product.count({
    where: { status: 'published', [Op.or]: [{ fulfillmentProvider: 'mock' }] },
  });
  if (count > 0) return true;
  const mockVariants = await ProductVariant.count({
    where: { source: 'mock', removedAt: null },
    include: [{ model: Product, as: 'product', where: { status: 'published' }, required: true }],
  });
  return mockVariants > 0;
}

/** Facets for the shop page: only colors/sizes that are actually purchasable. */
export async function catalogFacets(): Promise<{ colors: ColorOption[]; sizes: string[] }> {
  const products = await listPublishedProducts();
  const colors = new Map<string, ColorOption>();
  const sizes = new Map<string, number>();
  for (const p of products) {
    for (const c of p.colors) if (!colors.has(c.name)) colors.set(c.name, { ...c, imageUrl: null });
    p.sizes.forEach((s, i) => sizes.set(s, Math.min(sizes.get(s) ?? 999, i)));
  }
  const sizeOrder = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
  return {
    colors: [...colors.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sizes: [...sizes.keys()].sort((a, b) => (sizeOrder.indexOf(a) + 1 || 99) - (sizeOrder.indexOf(b) + 1 || 99)),
  };
}
