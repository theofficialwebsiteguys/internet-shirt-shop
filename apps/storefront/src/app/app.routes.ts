import { Routes } from '@angular/router';

/**
 * Paths here are fixed by things outside the storefront and must not be renamed
 * casually: `sitemap.xml` advertises the public ones, Stripe and the mock
 * gateway redirect to `/checkout/*`, and emailed tracking links point at
 * `/track/:token`.
 */
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./pages/home/home').then((m) => m.Home),
  },
  {
    path: 'shop',
    loadComponent: () => import('./pages/shop/shop').then((m) => m.Shop),
  },
  {
    path: 'products/:slug',
    loadComponent: () => import('./pages/product/product').then((m) => m.ProductPage),
  },
  {
    path: 'collections',
    loadComponent: () => import('./pages/collections/collections').then((m) => m.Collections),
  },
  {
    path: 'collections/:slug',
    loadComponent: () => import('./pages/collection/collection').then((m) => m.CollectionPage),
  },
  {
    path: 'cart',
    loadComponent: () => import('./pages/cart/cart').then((m) => m.CartPage),
  },
  {
    path: 'checkout/success',
    loadComponent: () => import('./pages/checkout-success/checkout-success').then((m) => m.CheckoutSuccess),
  },
  {
    path: 'checkout/cancel',
    loadComponent: () => import('./pages/checkout-cancel/checkout-cancel').then((m) => m.CheckoutCancel),
  },
  {
    path: 'checkout/mock',
    loadComponent: () => import('./pages/checkout-mock/checkout-mock').then((m) => m.CheckoutMock),
  },
  {
    path: 'track',
    loadComponent: () => import('./pages/track-request/track-request').then((m) => m.TrackRequest),
  },
  {
    path: 'track/:token',
    loadComponent: () => import('./pages/track/track').then((m) => m.TrackPage),
  },
  {
    path: 'size-guide',
    loadComponent: () => import('./pages/size-guide/size-guide').then((m) => m.SizeGuide),
  },
  {
    path: 'contact',
    loadComponent: () => import('./pages/contact/contact').then((m) => m.Contact),
  },
  // Policy copy is owner-edited in the admin; one component renders any of it.
  {
    path: 'faq',
    loadComponent: () => import('./pages/policy/policy').then((m) => m.Policy),
    data: { keys: ['faq'], heading: 'Frequently asked questions' },
  },
  {
    path: 'shipping-returns',
    loadComponent: () => import('./pages/policy/policy').then((m) => m.Policy),
    data: { keys: ['shipping', 'returns'], heading: 'Shipping and returns' },
  },
  {
    path: 'privacy',
    loadComponent: () => import('./pages/policy/policy').then((m) => m.Policy),
    data: { keys: ['privacy'], heading: 'Privacy policy' },
  },
  {
    path: 'terms',
    loadComponent: () => import('./pages/policy/policy').then((m) => m.Policy),
    data: { keys: ['terms'], heading: 'Terms of service' },
  },
  // Owner admin. Client-rendered, behind a session; see admin/admin.routes.ts.
  {
    path: 'admin',
    loadChildren: () => import('./admin/admin.routes').then((m) => m.ADMIN_ROUTES),
  },
  {
    path: '**',
    loadComponent: () => import('./pages/not-found/not-found').then((m) => m.NotFound),
  },
];
