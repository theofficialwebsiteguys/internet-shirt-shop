import { Router, type Request } from 'express';
import { z } from 'zod';
import { MOCK_SHOP } from '../integrations/printify/mock-data.js';
import { getPrintifyCatalog } from '../integrations/registry.js';
import { enqueueJob } from '../jobs/queue.js';
import { clientIp, parse, rateLimit } from '../middleware/common.js';
import type { AuditActor } from '../modules/admin/audit.service.js';
import { audit } from '../modules/admin/audit.service.js';
import {
  addProductImage,
  createCollection,
  deleteCollection,
  getAdminProduct,
  listAdminCollections,
  listAdminProducts,
  setCollectionProducts,
  setHomepageFeaturedCollection,
  setPricesBySize,
  setProductStatus,
  updateCollection,
  updateProduct,
  updateProductImage,
  updateVariants,
} from '../modules/catalog/admin-catalog.service.js';
import { getProductPreview } from '../modules/catalog/catalog.service.js';
import { importPrintifyProduct, listPrintifyProducts, previewPrintifyProduct, syncPrintifyProduct } from '../modules/catalog/printify-catalog.service.js';
import { patchSetting } from '../modules/settings/settings.service.js';
import { getConfig } from '../config/env.js';
import { badRequest } from '../utils/errors.js';
import { pageField, slugField, uuidField } from '../utils/validation.js';

function actorOf(req: Request): AuditActor {
  return { type: 'admin', id: req.admin!.id, ip: clientIp(req) };
}

const text = (max: number) => z.string().trim().max(max);
const nullableText = (max: number) => text(max).nullable();
const imageSrc = z.string().trim().max(1000);
const linkList = z.array(z.object({ label: text(40).min(1), url: z.string().trim().max(500).regex(/^https:\/\/\S+$/) })).max(8);

const productPatch = z
  .object({
    name: text(160).min(1),
    shortName: nullableText(80),
    slug: slugField,
    shortDescription: nullableText(500),
    description: nullableText(10_000),
    collectionId: uuidField.nullable(),
    manufacturer: nullableText(80),
    garmentModel: nullableText(40),
    garmentType: nullableText(80),
    material: nullableText(200),
    fit: nullableText(200),
    fabricWeight: nullableText(120),
    careInstructions: z.array(text(200).min(1)).max(12),
    features: z.array(text(200).min(1)).max(12),
    isFeatured: z.boolean(),
    displayOrder: z.number().int().min(0).max(10_000),
    collectionDisplayOrder: z.number().int().min(0).max(10_000),
    seoTitle: nullableText(70),
    seoDescription: nullableText(170),
  })
  .partial()
  .strict();

const collectionInput = z
  .object({
    name: text(120).min(1),
    slug: slugField,
    description: nullableText(4000),
    artworkUrl: imageSrc.nullable(),
    featuredImageUrl: imageSrc.nullable(),
    displayOrder: z.number().int().min(0).max(10_000),
    isPublished: z.boolean(),
    isFeatured: z.boolean(),
    seoTitle: nullableText(70),
    seoDescription: nullableText(170),
    marketingLinks: linkList,
  })
  .partial()
  .strict();

const priceCents = z.number().int().min(100).max(100_000);

export function adminCatalogRouter(): Router {
  const r = Router();

  // ---- Products ------------------------------------------------------------------------------
  r.get('/products', async (_req, res) => {
    res.json(await listAdminProducts());
  });

  r.get('/products/:id', async (req, res) => {
    res.json(await getAdminProduct(parse(uuidField, req.params.id)));
  });

  /** Storefront-shaped preview of a draft, rendered by the admin "Preview" button. */
  r.get('/products/:id/preview', async (req, res) => {
    res.json(await getProductPreview(parse(uuidField, req.params.id)));
  });

  r.patch('/products/:id', async (req, res) => {
    res.json(await updateProduct(parse(uuidField, req.params.id), parse(productPatch, req.body), actorOf(req)));
  });

  r.post('/products/:id/status', async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(['published', 'draft', 'archived']) }), req.body);
    res.json(await setProductStatus(parse(uuidField, req.params.id), status, actorOf(req)));
  });

  r.patch('/products/:id/variants', async (req, res) => {
    const { updates } = parse(
      z.object({ updates: z.array(z.object({ id: uuidField, priceCents: priceCents.optional(), isActive: z.boolean().optional() })).min(1).max(500) }),
      req.body,
    );
    res.json(await updateVariants(parse(uuidField, req.params.id), updates, actorOf(req)));
  });

  r.post('/products/:id/prices-by-size', async (req, res) => {
    const body = parse(z.object({ prices: z.record(z.string().max(10), priceCents), saveAsDefault: z.boolean().default(false) }), req.body);
    if (Object.keys(body.prices).length === 0) throw badRequest('Provide at least one size price.');
    res.json(await setPricesBySize(parse(uuidField, req.params.id), body.prices, actorOf(req), body.saveAsDefault));
  });

  r.post('/products/:id/images', async (req, res) => {
    const body = parse(
      z.object({ src: imageSrc.min(1), alt: nullableText(200).optional(), view: z.enum(['front', 'back', 'other']).optional(), colorName: nullableText(60).optional() }),
      req.body,
    );
    res.status(201).json(await addProductImage(parse(uuidField, req.params.id), body, actorOf(req)));
  });

  r.patch('/products/:id/images/:imageId', async (req, res) => {
    const body = parse(
      z.object({
        alt: nullableText(200),
        isHidden: z.boolean(),
        isDefault: z.boolean(),
        displayOrder: z.number().int().min(0).max(10_000),
        colorName: nullableText(60),
        view: z.enum(['front', 'back', 'other']),
      }).partial().strict(),
      req.body,
    );
    res.json(await updateProductImage(parse(uuidField, req.params.id), parse(uuidField, req.params.imageId), body, actorOf(req)));
  });

  r.post('/products/:id/sync', rateLimit({ name: 'product-sync', windowMs: 60_000, max: 20 }), async (req, res) => {
    const id = parse(uuidField, req.params.id);
    const result = await syncPrintifyProduct(id);
    await audit(actorOf(req), 'catalog.product_sync_manual', 'product', id, { status: result.status });
    res.json({ result, product: await getAdminProduct(id) });
  });

  // ---- Printify catalog ----------------------------------------------------------------------
  r.get('/printify/shops', async (_req, res) => {
    const catalog = getPrintifyCatalog();
    const shops = catalog.isMock ? [MOCK_SHOP] : await catalog.listShops();
    res.json({ isMock: catalog.isMock, configuredShopId: getConfig().printify.shopId, shops });
  });

  r.post('/printify/shop', async (req, res) => {
    const { shopId } = parse(z.object({ shopId: z.string().regex(/^\d{1,20}$/) }), req.body);
    if (getConfig().printify.shopId) throw badRequest('PRINTIFY_SHOP_ID is set in the environment and takes precedence. Change it there.');
    await patchSetting('fulfillment', { printifyShopId: shopId }, { adminId: req.admin!.id });
    await audit(actorOf(req), 'integrations.printify_shop_selected', 'integration', 'printify', { shopId });
    res.json({ ok: true });
  });

  r.get('/printify/products', rateLimit({ name: 'printify-list', windowMs: 60_000, max: 60 }), async (req, res) => {
    const { page } = parse(z.object({ page: pageField }), req.query);
    res.json(await listPrintifyProducts(page));
  });

  r.get('/printify/products/:printifyId', rateLimit({ name: 'printify-list', windowMs: 60_000, max: 60 }), async (req, res) => {
    const printifyId = parse(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), req.params.printifyId);
    res.json(await previewPrintifyProduct(printifyId));
  });

  r.post('/printify/import', async (req, res) => {
    const body = parse(
      z.object({
        printifyProductId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        collectionId: uuidField.nullable().optional(),
        garmentProfileKey: z.string().max(60).nullable().optional(),
        targetProductId: uuidField.nullable().optional(),
        name: nullableText(160).optional(),
        slug: slugField.nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await importPrintifyProduct(body, actorOf(req)));
  });

  r.post('/printify/sync-all', async (req, res) => {
    const job = await enqueueJob('catalog.sync', { requestedBy: req.admin!.id }, { uniqueKey: `catalog.sync:manual:${Math.floor(Date.now() / 60_000)}`, priority: 30 });
    await audit(actorOf(req), 'catalog.sync_all_requested', 'integration', 'printify', {});
    res.status(202).json({ jobId: job.id, queued: job.created });
  });

  // ---- Collections ---------------------------------------------------------------------------
  r.get('/collections', async (_req, res) => {
    res.json(await listAdminCollections());
  });

  r.post('/collections', async (req, res) => {
    res.status(201).json(await createCollection(parse(collectionInput, req.body), actorOf(req)));
  });

  r.patch('/collections/:id', async (req, res) => {
    res.json(await updateCollection(parse(uuidField, req.params.id), parse(collectionInput, req.body), actorOf(req)));
  });

  r.put('/collections/:id/products', async (req, res) => {
    const { productIds } = parse(z.object({ productIds: z.array(uuidField).max(500) }), req.body);
    if (new Set(productIds).size !== productIds.length) throw badRequest('Duplicate product ids.');
    res.json(await setCollectionProducts(parse(uuidField, req.params.id), productIds, actorOf(req)));
  });

  r.post('/collections/homepage-featured', async (req, res) => {
    const { collectionId } = parse(z.object({ collectionId: uuidField.nullable() }), req.body);
    await setHomepageFeaturedCollection(collectionId, actorOf(req));
    res.json(await listAdminCollections());
  });

  r.delete('/collections/:id', async (req, res) => {
    parse(z.object({ confirm: z.literal(true) }), req.body ?? {});
    await deleteCollection(parse(uuidField, req.params.id), actorOf(req));
    res.json({ ok: true });
  });

  return r;
}
