import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ProductSummary } from '@iss/shared-types';
import { formatPriceRange } from '../core/money';

/** One product tile in a grid. Used by the home, shop and collection pages. */
@Component({
  selector: 'app-product-card',
  imports: [RouterLink],
  templateUrl: './product-card.html',
  styleUrl: './product-card.scss',
})
export class ProductCard {
  readonly product = input.required<ProductSummary>();
  /** The first tile on a page should not lazy-load: it is usually the largest paint. */
  readonly priority = input(false);

  protected readonly price = computed(() => {
    const p = this.product();
    return formatPriceRange(p.priceFromCents, p.priceToCents, p.currency);
  });

  /** At most five swatches are shown; the rest become a "+N" count. */
  protected readonly swatches = computed(() => this.product().colors.slice(0, 5));
  protected readonly extraColors = computed(() => Math.max(0, this.product().colors.length - 5));
}
