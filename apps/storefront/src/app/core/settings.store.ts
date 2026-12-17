import { Injectable, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ApiClient } from './api';

/**
 * Store-wide settings (name, contact details, shipping summary, demo-mode flags).
 * Loaded once and shared by the header, footer and checkout pages. The `id` lets
 * the server render hand its copy to the browser instead of refetching.
 */
@Injectable({ providedIn: 'root' })
export class SettingsStore {
  private readonly api = inject(ApiClient);

  private readonly resource = rxResource({
    stream: () => this.api.settings(),
    id: 'public-settings',
  });

  readonly settings = this.resource.value;
  readonly isLoading = this.resource.isLoading;

  readonly storeName = computed(() => this.settings()?.storeName ?? 'Internet Shirt Shop');
  readonly currency = computed(() => this.settings()?.currency ?? 'USD');
  readonly checkoutAvailable = computed(() => this.settings()?.checkoutAvailable ?? false);
  readonly isDemoMode = computed(() => this.settings()?.isDemoMode ?? false);
  readonly hasMockCatalog = computed(() => this.settings()?.hasMockCatalog ?? false);

  reload(): void {
    this.resource.reload();
  }
}
