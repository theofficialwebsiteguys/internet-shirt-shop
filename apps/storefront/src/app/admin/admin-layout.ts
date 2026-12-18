import { Component, Injectable, ViewEncapsulation, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Seo } from '../core/seo';
import { SettingsStore } from '../core/settings.store';
import { AdminApi, AdminSession } from './admin-api';
import type { AdminEnvironment, PauseState } from './admin-types';
import { ConfirmHost, NoticesHost } from './admin-ui';

/** Sets the browser title for an admin page and keeps it out of search engines. */
export function useAdminTitle(title: string): void {
  inject(Seo).apply({ title: `${title} · Admin`, noindex: true });
}

/**
 * Environment and fulfillment-pause state, shown in the admin header on every
 * page. Pages that change the pause state call `reload()`.
 */
@Injectable({ providedIn: 'root' })
export class AdminStatus {
  private readonly api = inject(AdminApi);

  readonly environment = rxResource({ stream: () => this.api.get<AdminEnvironment>('/environment') });
  readonly pause = rxResource({ stream: () => this.api.get<PauseState>('/fulfillment/pause') });

  readonly devTools = computed(() => this.environment.hasValue() && this.environment.value().devToolsEnabled);

  reload(): void {
    this.environment.reload();
    this.pause.reload();
  }
}

@Component({
  selector: 'app-admin-layout',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ConfirmHost, NoticesHost],
  templateUrl: './admin-layout.html',
  styleUrl: './admin.scss',
  // These styles cover every admin page. They load with the admin bundle only,
  // so storefront visitors never download them.
  encapsulation: ViewEncapsulation.None,
})
export class AdminLayout {
  private readonly api = inject(AdminApi);
  protected readonly session = inject(AdminSession);
  protected readonly status = inject(AdminStatus);
  protected readonly storeName = inject(SettingsStore).storeName;

  protected readonly nav = [
    { path: '/admin', label: 'Dashboard', exact: true },
    { path: '/admin/orders', label: 'Orders', exact: false },
    { path: '/admin/products', label: 'Products', exact: false },
    { path: '/admin/collections', label: 'Collections', exact: false },
    { path: '/admin/customers', label: 'Customers', exact: false },
    { path: '/admin/analytics', label: 'Analytics', exact: false },
    { path: '/admin/settings', label: 'Settings', exact: false },
    { path: '/admin/integrations', label: 'Integrations', exact: false },
  ];

  protected readonly env = computed(() => (this.status.environment.hasValue() ? this.status.environment.value() : null));
  protected readonly pause = computed(() => (this.status.pause.hasValue() ? this.status.pause.value() : null));

  constructor() {
    // The session might have been restored on a previous visit; refresh status each time the admin opens.
    this.status.reload();
  }

  protected signOut(): void {
    void this.api.logout();
  }
}
