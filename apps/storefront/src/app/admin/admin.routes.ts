import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { AdminApi } from './admin-api';
import { AdminLayout } from './admin-layout';

/** Every admin page except the login screen requires a signed-in session. */
export const adminGuard: CanActivateFn = async (_route, state) => {
  const api = inject(AdminApi);
  const router = inject(Router);
  try {
    if (await api.restore()) return true;
  } catch {
    return router.createUrlTree(['/admin/login'], { queryParams: { next: state.url, offline: 1 } });
  }
  return router.createUrlTree(['/admin/login'], { queryParams: { next: state.url } });
};

export const ADMIN_ROUTES: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./pages/login').then((m) => m.AdminLogin),
  },
  {
    path: '',
    component: AdminLayout,
    canActivate: [adminGuard],
    canActivateChild: [adminGuard],
    children: [
      { path: '', loadComponent: () => import('./pages/dashboard').then((m) => m.AdminDashboard) },
      { path: 'orders', loadComponent: () => import('./pages/orders').then((m) => m.AdminOrders) },
      { path: 'orders/:id', loadComponent: () => import('./pages/order-detail').then((m) => m.AdminOrderDetail) },
      { path: 'products', loadComponent: () => import('./pages/products').then((m) => m.AdminProducts) },
      { path: 'products/:id', loadComponent: () => import('./pages/product-edit').then((m) => m.AdminProductEdit) },
      { path: 'collections', loadComponent: () => import('./pages/collections').then((m) => m.AdminCollections) },
      { path: 'customers', loadComponent: () => import('./pages/customers').then((m) => m.AdminCustomers) },
      { path: 'customers/:id', loadComponent: () => import('./pages/customer-detail').then((m) => m.AdminCustomerDetail) },
      { path: 'analytics', loadComponent: () => import('./pages/analytics').then((m) => m.AdminAnalytics) },
      { path: 'settings', loadComponent: () => import('./pages/settings').then((m) => m.AdminSettings) },
      { path: 'integrations', loadComponent: () => import('./pages/integrations').then((m) => m.AdminIntegrations) },
      { path: '**', redirectTo: '' },
    ],
  },
];
