import { Component, computed, effect, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiClient } from '../../core/api';
import { Seo } from '../../core/seo';
import { ProductCard } from '../../shared/product-card';

@Component({
  selector: 'app-shop',
  imports: [RouterLink, ProductCard],
  templateUrl: './shop.html',
  styleUrl: './shop.scss',
})
export class Shop {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly seo = inject(Seo);

  /** Filters live in the URL so a filtered view can be linked and shared. */
  private readonly queryParams = toSignal(this.route.queryParamMap, { requireSync: true });

  protected readonly color = computed(() => this.queryParams().get('color') ?? null);
  protected readonly size = computed(() => this.queryParams().get('size') ?? null);
  protected readonly hasFilters = computed(() => this.color() !== null || this.size() !== null);

  protected readonly facets = rxResource({
    stream: () => this.api.facets(),
    id: 'shop-facets',
  });

  protected readonly products = rxResource({
    params: () => ({ color: this.color(), size: this.size() }),
    stream: ({ params }) =>
      this.api.products({
        ...(params.color ? { color: params.color } : {}),
        ...(params.size ? { size: params.size } : {}),
      }),
  });

  protected readonly resultCount = computed(() => this.products.value()?.length ?? 0);

  constructor() {
    effect(() => {
      const filters = [this.color(), this.size()].filter(Boolean).join(', ');
      this.seo.apply({
        title: filters ? `Shop ${filters}` : 'Shop all shirts',
        description: 'Every shirt in the shop, printed to order in the colour and size you pick.',
        path: '/shop',
        // Filtered permutations would compete with the unfiltered page in search results.
        noindex: this.hasFilters(),
      });
    });
  }

  protected setFilter(key: 'color' | 'size', value: string | null): void {
    const current = key === 'color' ? this.color() : this.size();
    void this.router.navigate([], {
      relativeTo: this.route,
      // Selecting the active value again clears it.
      queryParams: { [key]: value === current ? null : value },
      queryParamsHandling: 'merge',
    });
  }

  protected clearFilters(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: {} });
  }
}
