import { Router } from 'express';
import { Collection, Product } from '../database/models/index.js';
import { getConfig } from '../config/env.js';
import { listPublishedCollections } from '../modules/catalog/catalog.service.js';

const STATIC_PATHS = ['/', '/shop', '/collections', '/size-guide', '/faq', '/contact', '/shipping-returns', '/privacy', '/terms'];

const xmlEscape = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

/**
 * sitemap.xml for public, indexable pages only. Admin, cart, checkout and tracking pages are
 * excluded (and also marked noindex by the storefront). The storefront proxies /sitemap.xml here.
 */
export function seoRouter(): Router {
  const r = Router();
  r.get('/sitemap.xml', async (_req, res) => {
    const base = getConfig().appUrl.replace(/\/$/, '');
    const products = await Product.findAll({ where: { status: 'published' }, attributes: ['slug', 'updatedAt'] });
    // Only collections that are published AND contain published products are listed publicly.
    const visible = new Set((await listPublishedCollections()).map((c) => c.slug));
    const collections = (await Collection.findAll({ where: { isPublished: true }, attributes: ['slug', 'updatedAt'] })).filter((c) => visible.has(c.slug));
    const urls = [
      ...STATIC_PATHS.map((p) => ({ loc: `${base}${p}`, lastmod: null as Date | null })),
      ...collections.map((c) => ({ loc: `${base}/collections/${c.slug}`, lastmod: c.updatedAt })),
      ...products.map((p) => ({ loc: `${base}/products/${p.slug}`, lastmod: p.updatedAt })),
    ];
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${xmlEscape(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString().slice(0, 10)}</lastmod>` : ''}</url>`)
      .join('\n')}\n</urlset>\n`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(body);
  });
  return r;
}
