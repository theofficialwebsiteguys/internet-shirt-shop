import { getConfig } from '../config/env.js';
import { MOCK_PRINTIFY_PRODUCTS } from '../integrations/printify/mock-data.js';
import { getPrintifyCatalog } from '../integrations/registry.js';
import { SYSTEM_ACTOR } from '../modules/admin/audit.service.js';
import { importPrintifyProduct } from '../modules/catalog/printify-catalog.service.js';
import { getSetting, patchSetting } from '../modules/settings/settings.service.js';
import { Collection, Product, ProductImage, ShippingRule } from './models/index.js';

/**
 * Idempotent initial data:
 *  - the US shipping rule ($4.95 first item, PROVISIONAL additional-item rate: an owner decision);
 *  - the Never Forget collection;
 *  - the two launch products with the owner's copy.
 *
 * With no PRINTIFY_API_TOKEN (development), products are imported from the clearly-labelled MOCK
 * catalog and published so the full mock purchase flow works. With a token configured, the seed
 * creates unpublished drafts only and never calls Printify: the owner links each draft to the real
 * Printify product in Admin > Products > Import (see docs/PRINTIFY_SETUP.md).
 */

type Log = (message: string) => void;

const COLLECTION = {
  slug: 'never-forget',
  name: 'Never Forget.',
  description: 'Wordmark T-shirts printed to order on heavyweight, garment-dyed Comfort Colors tees.',
  seoTitle: 'Never Forget. Collection',
  seoDescription: 'The Never Forget. collection: wordmark T-shirts printed to order on garment-dyed Comfort Colors 1717 tees.',
};

const PRODUCTS = [
  {
    mockId: 'MOCK-CLASSIC-PRODUCT',
    slug: 'never-forget-classic-tee',
    name: 'Never Forget. — The Classic Tee',
    shortName: 'The Classic Tee',
    shortDescription: 'The Never Forget. wordmark across the chest on a heavyweight, garment-dyed tee.',
    description:
      'The Classic Tee features the Never Forget. wordmark across the chest. Printed on a heavyweight, garment-dyed Comfort Colors T-shirt with a relaxed unisex fit, designed for comfortable everyday wear.',
    seoDescription: 'The Classic Tee: the Never Forget. wordmark across the chest, printed on a heavyweight, garment-dyed Comfort Colors 1717 T-shirt.',
    displayOrder: 1,
  },
  {
    mockId: 'MOCK-SUBTLE-PRODUCT',
    slug: 'never-forget-subtle-tee',
    name: 'Never Forget. — The Subtle Tee',
    shortName: 'The Subtle Tee',
    shortDescription: 'A smaller, stacked Never Forget. wordmark on the left chest.',
    description:
      'The Subtle Tee features a smaller, stacked Never Forget. wordmark on the left chest. Printed on the same heavyweight, garment-dyed Comfort Colors T-shirt for a comfortable and understated everyday fit.',
    seoDescription: 'The Subtle Tee: a small stacked Never Forget. wordmark on the left chest of a heavyweight, garment-dyed Comfort Colors 1717 T-shirt.',
    displayOrder: 2,
  },
] as const;

async function seedShipping(log: Log) {
  const existing = await ShippingRule.findOne({ where: { countryCode: 'US', isActive: true } });
  if (existing) return log('  shipping rule: exists (unchanged)');
  await ShippingRule.create({
    name: 'United States: standard (additional-item rate PROVISIONAL, owner to confirm)',
    countryCode: 'US',
    firstItemCents: 495,
    // PROVISIONAL owner decision: the brief fixes $4.95 for the first shirt and forbids assuming
    // another full $4.95 per extra item. Confirm against Printify's provider rates before launch.
    additionalItemCents: 200,
    groupBy: 'provider',
    freeShippingEnabled: false,
    freeShippingThresholdCents: null,
    estimatedProviderFirstItemCents: null,
    estimatedProviderAdditionalItemCents: null,
    estimatedDaysMin: null,
    estimatedDaysMax: null,
  });
  log('  shipping rule: created (US, $4.95 first item, $2.00 additional item PROVISIONAL)');
}

async function seedCollection(log: Log): Promise<Collection> {
  const [collection, created] = await Collection.findOrCreate({
    where: { slug: COLLECTION.slug },
    defaults: {
      ...COLLECTION,
      artworkUrl: '/assets/brand/never-forget/never-forget-wordmark-black.svg',
      featuredImageUrl: null,
      displayOrder: 0,
      isPublished: true,
      isFeatured: true,
      marketingLinks: [],
    },
  });
  log(`  collection "${collection.name}": ${created ? 'created' : 'exists'}`);
  const storefront = await getSetting('storefront', { fresh: true });
  if (!storefront.featuredCollectionId) await patchSetting('storefront', { featuredCollectionId: collection.id });
  return collection;
}

async function seedProducts(collection: Collection, log: Log) {
  const config = getConfig();
  const catalog = getPrintifyCatalog();
  const useMock = catalog.isMock;
  for (const def of PRODUCTS) {
    let product = await Product.findOne({ where: { slug: def.slug } });
    if (product) {
      log(`  product ${def.slug}: exists (unchanged)`);
      continue;
    }
    const copy = {
      name: def.name,
      shortName: def.shortName,
      shortDescription: def.shortDescription,
      description: def.description,
      seoTitle: def.shortName,
      seoDescription: def.seoDescription,
      collectionId: collection.id,
      isFeatured: true,
      displayOrder: def.displayOrder,
      collectionDisplayOrder: def.displayOrder,
    };
    if (useMock) {
      if (!MOCK_PRINTIFY_PRODUCTS.some((p) => p.id === def.mockId)) throw new Error(`Mock product ${def.mockId} missing`);
      const { productId } = await importPrintifyProduct(
        { printifyProductId: def.mockId, collectionId: collection.id, name: def.name, slug: def.slug, garmentProfileKey: 'comfort-colors-1717' },
        SYSTEM_ACTOR,
      );
      product = (await Product.findByPk(productId))!;
      await product.update(copy);
      // Alt text for the sample mockups (owner can edit; replaced when real Printify images are linked).
      const images = await ProductImage.findAll({ where: { productId } });
      for (const img of images) {
        await img.update({ alt: `${def.shortName} in ${img.colorName ?? 'sample color'}, ${img.view} view (sample mockup)` });
      }
      const canPublish = !config.isProduction && config.payments.stripeKeyMode !== 'live';
      if (canPublish) await product.update({ status: 'published', publishedAt: new Date() });
      log(`  product ${def.slug}: imported from MOCK catalog${canPublish ? ' and published (mock data)' : ' as draft'}`);
    } else {
      await Product.create({
        ...copy,
        slug: def.slug,
        manufacturer: 'Comfort Colors',
        garmentModel: '1717',
        garmentType: null,
        material: null,
        fit: null,
        fabricWeight: null,
        careInstructions: [],
        features: [],
        status: 'draft',
        printifyShopId: null,
        printifyProductId: null,
        printProviderId: null,
        blueprintId: null,
        externalTitle: null,
        externalUpdatedAt: null,
        lastSyncedAt: null,
        syncError: null,
        publishedAt: null,
      });
      log(`  product ${def.slug}: draft created (link it to the real Printify product in Admin > Products)`);
    }
  }
}

/** Idempotent; safe to run repeatedly. */
export async function seedInitialData(log: Log = () => {}): Promise<void> {
  await seedShipping(log);
  const collection = await seedCollection(log);
  await seedProducts(collection, log);
}
