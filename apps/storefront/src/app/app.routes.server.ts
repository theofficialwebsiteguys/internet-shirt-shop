import { RenderMode, ServerRoute } from '@angular/ssr';

/**
 * Everything the storefront shows comes from the database through the API, so
 * public pages are rendered per request rather than prerendered at build time.
 *
 * Cart, checkout results and order tracking are specific to one visitor and are
 * excluded from the sitemap, so they render in the browser only: nothing
 * personal is ever written into a server-rendered response.
 *
 * Routes are listed individually rather than leaning on the wildcard so that the
 * wildcard means what it says, and unknown paths answer with a real 404 instead
 * of a soft one.
 */
export const serverRoutes: ServerRoute[] = [
  // Visitor-specific: rendered in the browser.
  { path: 'cart', renderMode: RenderMode.Client },
  { path: 'checkout/success', renderMode: RenderMode.Client },
  { path: 'checkout/cancel', renderMode: RenderMode.Client },
  { path: 'checkout/mock', renderMode: RenderMode.Client },
  { path: 'track', renderMode: RenderMode.Client },
  { path: 'track/:token', renderMode: RenderMode.Client },

  // Admin: never server-rendered. It needs the session cookie and is noindex.
  { path: 'admin', renderMode: RenderMode.Client },
  { path: 'admin/**', renderMode: RenderMode.Client },

  // Public and indexable: rendered on the server for crawlers and first paint.
  { path: '', renderMode: RenderMode.Server },
  { path: 'shop', renderMode: RenderMode.Server },
  { path: 'products/:slug', renderMode: RenderMode.Server },
  { path: 'collections', renderMode: RenderMode.Server },
  { path: 'collections/:slug', renderMode: RenderMode.Server },
  { path: 'size-guide', renderMode: RenderMode.Server },
  { path: 'contact', renderMode: RenderMode.Server },
  { path: 'faq', renderMode: RenderMode.Server },
  { path: 'shipping-returns', renderMode: RenderMode.Server },
  { path: 'privacy', renderMode: RenderMode.Server },
  { path: 'terms', renderMode: RenderMode.Server },

  { path: '**', renderMode: RenderMode.Server, status: 404 },
];
