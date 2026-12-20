import { Component, computed, effect, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { map, of, switchMap } from 'rxjs';
import { ApiClient } from '../../core/api';
import { formatMoney } from '../../core/money';
import { Seo } from '../../core/seo';
import { SettingsStore } from '../../core/settings.store';
import { ProductCard } from '../../shared/product-card';

@Component({
  selector: 'app-home',
  imports: [RouterLink, ProductCard],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);
  private readonly settingsStore = inject(SettingsStore);

  protected readonly settings = this.settingsStore.settings;

  /**
   * Featured products when the owner has chosen some, otherwise the newest of
   * the catalogue, so a freshly seeded store still has a usable home page.
   */
  protected readonly featured = rxResource({
    stream: () =>
      this.api.products({ featured: true }).pipe(
        switchMap((products) => (products.length > 0 ? of(products) : this.api.products())),
        map((products) => products.slice(0, 8)),
      ),
    id: 'home-featured',
  });

  /** The collection chosen under Admin > Collections > Homepage. "None" keeps collections off this page. */
  protected readonly collection = rxResource({
    params: () => this.settings()?.featuredCollectionSlug ?? undefined,
    stream: ({ params }) => this.api.collection(params),
    id: 'home-collection',
  });

  /** Headline shipping promise, shown only when the store configured one. */
  protected readonly freeShipping = computed(() => {
    const domestic = this.settings()?.shipping?.[0];
    const threshold = domestic?.freeShippingThresholdCents;
    return threshold ? `Free shipping on orders over ${formatMoney(threshold, this.settingsStore.currency())}` : null;
  });

  protected readonly deliveryEstimate = computed(() => {
    const domestic = this.settings()?.shipping?.[0];
    const { estimatedBusinessDaysMin: min, estimatedBusinessDaysMax: max } = domestic ?? {};
    if (!min || !max) return null;
    return `Made to order and delivered in about ${min}–${max} business days`;
  });

  constructor() {
    effect(() => {
      const settings = this.settings();
      this.seo.apply({
        title: '',
        description: settings?.tagline ?? 'Made-to-order shirts printed and shipped on demand.',
        path: '/',
      });
    });
  }
}
