import { Router, type Response } from 'express';
import { z } from 'zod';
import { clientIp, noStore, parse, rateLimit } from '../middleware/common.js';
import {
  catalogFacets,
  getPublishedCollection,
  getPublishedProduct,
  listPublishedCollections,
  listPublishedProducts,
} from '../modules/catalog/catalog.service.js';
import { getTrackingByToken, requestTrackingLink } from '../modules/orders/tracking.service.js';
import { createCheckout, getCheckoutStatus, MAX_LINES, MAX_QUANTITY_PER_LINE, validateCart } from '../modules/payments/checkout.service.js';
import { getGarmentGuides, getPolicyPage, getPublicSettings } from '../modules/settings/public-settings.js';
import { submitContact, SUPPORT_TOPICS } from '../modules/support/support.service.js';
import { emailField, slugField, uuidField } from '../utils/validation.js';

/** Short shared caching for public catalog reads; edits in the admin appear within a minute. */
function publicCache(res: Response, seconds = 30) {
  res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 4}`);
}

const slugParam = slugField;
const uuid = uuidField;

const cartLine = z.object({ variantId: uuid, quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_LINE) });
const cartSchema = z.object({ items: z.array(cartLine).min(1).max(MAX_LINES), country: z.string().length(2).optional() });

const touch = z
  .object({
    utmSource: z.string().max(200).optional(),
    utmMedium: z.string().max(200).optional(),
    utmCampaign: z.string().max(200).optional(),
    utmContent: z.string().max(200).optional(),
    utmTerm: z.string().max(200).optional(),
    referrer: z.string().max(500).optional(),
    landingPath: z.string().max(500).optional(),
    clickIdType: z.enum(['gclid', 'fbclid', 'ttclid']).optional(),
    at: z.string().max(40).optional(),
  })
  .strip();

const checkoutSchema = z.object({
  items: z.array(cartLine).min(1).max(MAX_LINES),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/),
  attribution: z.object({ sessionKey: z.string().max(100).optional(), firstTouch: touch.optional(), lastTouch: touch.optional() }).strip().optional(),
});

const contactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: emailField,
  orderNumber: z.string().trim().max(40).regex(/^[A-Za-z0-9-]*$/).optional().nullable(),
  topic: z.enum(SUPPORT_TOPICS),
  message: z.string().trim().min(10).max(5000),
  website: z.string().max(500).optional(), // honeypot: real users never fill this in
});

const trackingRequestSchema = z.object({
  email: emailField,
  orderNumber: z.string().trim().max(40).regex(/^[A-Za-z0-9-]+$/),
});

export function publicRouter(): Router {
  const r = Router();

  r.get('/settings', async (_req, res) => {
    publicCache(res, 30);
    res.json(await getPublicSettings());
  });

  r.get('/products', async (req, res) => {
    const q = parse(
      z.object({ collection: slugParam.optional(), featured: z.enum(['true', 'false']).optional(), color: z.string().max(60).optional(), size: z.string().max(10).optional() }),
      req.query,
    );
    publicCache(res);
    res.json(await listPublishedProducts({ collectionSlug: q.collection, featured: q.featured === 'true' ? true : undefined, color: q.color, size: q.size }));
  });

  r.get('/products/facets', async (_req, res) => {
    publicCache(res);
    res.json(await catalogFacets());
  });

  r.get('/products/:slug', async (req, res) => {
    const slug = parse(slugParam, req.params.slug);
    publicCache(res);
    res.json(await getPublishedProduct(slug));
  });

  r.get('/collections', async (_req, res) => {
    publicCache(res);
    res.json(await listPublishedCollections());
  });

  r.get('/collections/:slug', async (req, res) => {
    const slug = parse(slugParam, req.params.slug);
    publicCache(res);
    res.json(await getPublishedCollection(slug));
  });

  r.get('/pages/:key', async (req, res) => {
    publicCache(res, 60);
    res.json(await getPolicyPage(String(req.params.key)));
  });

  r.get('/size-guide', async (_req, res) => {
    publicCache(res, 60);
    res.json(await getGarmentGuides());
  });

  r.post('/cart/validate', rateLimit({ name: 'cart', windowMs: 60_000, max: 120 }), noStore, async (req, res) => {
    const body = parse(cartSchema, req.body);
    res.json(await validateCart(body.items, body.country ?? 'US'));
  });

  r.post('/checkout', rateLimit({ name: 'checkout', windowMs: 10 * 60_000, max: 20 }), noStore, async (req, res) => {
    const body = parse(checkoutSchema, req.body);
    res.status(201).json(await createCheckout(body, { ip: clientIp(req) }));
  });

  r.get('/checkout/status', rateLimit({ name: 'checkout-status', windowMs: 60_000, max: 60 }), noStore, async (req, res) => {
    const { session_id } = parse(z.object({ session_id: z.string().min(10).max(255) }), req.query);
    res.json(await getCheckoutStatus(session_id));
  });

  // Tracking: the token is the credential. Lookups are rate limited and never reveal whether an order exists.
  r.get('/tracking/:token', rateLimit({ name: 'tracking', windowMs: 10 * 60_000, max: 60 }), noStore, async (req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.json(await getTrackingByToken(String(req.params.token)));
  });

  r.post(
    '/tracking/request-link',
    rateLimit({ name: 'tracking-link', windowMs: 60 * 60_000, max: 5 }),
    noStore,
    async (req, res) => {
      const body = parse(trackingRequestSchema, req.body);
      await requestTrackingLink(body.email, body.orderNumber);
      // Identical response whether or not the order exists (no enumeration).
      res.status(202).json({ ok: true, message: 'If the details match an order, we have emailed a tracking link to that address.' });
    },
  );

  r.post('/support/contact', rateLimit({ name: 'contact', windowMs: 60 * 60_000, max: 5 }), noStore, async (req, res) => {
    const body = parse(contactSchema, req.body);
    if (body.website) {
      // Honeypot filled: pretend success without sending anything.
      res.status(202).json({ ok: true });
      return;
    }
    await submitContact(body, clientIp(req));
    res.status(202).json({ ok: true });
  });

  return r;
}
