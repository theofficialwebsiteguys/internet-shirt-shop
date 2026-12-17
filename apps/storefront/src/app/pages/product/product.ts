import { Component, computed, effect, inject, linkedSignal, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { ProductDetail } from '@iss/shared-types';
import { ApiClient, isNotFound } from '../../core/api';
import { CartStore, MAX_QUANTITY_PER_LINE } from '../../core/cart.store';
import { formatMoney, formatPriceRange } from '../../core/money';
import { SITE_ORIGIN, Seo } from '../../core/seo';

@Component({
  selector: 'app-product',
  imports: [RouterLink],
  templateUrl: './product.html',
  styleUrl: './product.scss',
})
export class ProductPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);
  private readonly origin = inject(SITE_ORIGIN);

  protected readonly cart = inject(CartStore);
  protected readonly maxQuantity = MAX_QUANTITY_PER_LINE;

  private readonly slug = toSignal(this.route.paramMap, { requireSync: true });

  protected readonly product = rxResource({
    params: () => this.slug().get('slug') ?? undefined,
    stream: ({ params }) => this.api.product(params),
  });

  protected readonly notFound = computed(() => isNotFound(this.product.error()));

  // -- Variant selection ----------------------------------------------------

  /** Colours in the order the API returned them, with sold-out ones kept visible. */
  protected readonly colors = computed(() => {
    const product = this.product.value();
    if (!product) return [];
    const seen = new Map<string, { name: string; hex: string | null; available: boolean }>();
    for (const variant of product.variants) {
      const existing = seen.get(variant.color);
      if (existing) existing.available ||= variant.available;
      else seen.set(variant.color, { name: variant.color, hex: variant.colorHex, available: variant.available });
    }
    return [...seen.values()];
  });

  /** Selection resets when the route moves to a different product. */
  protected readonly selectedColor = linkedSignal<ProductDetail | undefined, string | null>({
    source: () => this.product.value(),
    computation: (product, previous) => {
      if (!product) return null;
      const colors = product.variants.map((v) => v.color);
      if (previous?.value && colors.includes(previous.value)) return previous.value;
      return product.variants.find((v) => v.available)?.color ?? colors[0] ?? null;
    },
  });

  protected readonly sizes = computed(() => {
    const product = this.product.value();
    const color = this.selectedColor();
    if (!product || !color) return [];
    return product.variants
      .filter((variant) => variant.color === color)
      .map((variant) => ({ size: variant.size, available: variant.available }));
  });

  protected readonly selectedSize = linkedSignal<string | null, string | null>({
    source: () => this.selectedColor(),
    computation: (_color, previous) => {
      const sizes = this.sizes();
      if (previous?.value && sizes.some((s) => s.size === previous.value)) return previous.value;
      return sizes.find((s) => s.available)?.size ?? sizes[0]?.size ?? null;
    },
  });

  protected readonly selectedVariant = computed(() => {
    const product = this.product.value();
    const color = this.selectedColor();
    const size = this.selectedSize();
    if (!product || !color || !size) return null;
    return product.variants.find((variant) => variant.color === color && variant.size === size) ?? null;
  });

  protected readonly quantity = signal(1);

  protected readonly price = computed(() => {
    const product = this.product.value();
    if (!product) return '';
    const variant = this.selectedVariant();
    return variant
      ? formatMoney(variant.priceCents, product.currency)
      : formatPriceRange(product.priceFromCents, product.priceToCents, product.currency);
  });

  // -- Gallery --------------------------------------------------------------

  /** Images for the chosen colour, falling back to the ones with no colour set. */
  protected readonly images = computed(() => {
    const product = this.product.value();
    if (!product) return [];
    const color = this.selectedColor();
    const forColor = product.images.filter((image) => image.color === color);
    const generic = product.images.filter((image) => image.color === null);
    const images = forColor.length > 0 ? [...forColor, ...generic] : product.images;
    return images.length > 0 ? images : [];
  });

  protected readonly activeImageIndex = linkedSignal<number, number>({
    source: () => this.images().length,
    computation: (count, previous) => (previous?.value && previous.value < count ? previous.value : 0),
  });

  protected readonly activeImage = computed(() => this.images()[this.activeImageIndex()] ?? null);

  // -- Add to cart ----------------------------------------------------------

  protected readonly addError = signal<string | null>(null);
  protected readonly added = signal(false);

  constructor() {
    effect(() => {
      const product = this.product.value();
      if (!product) {
        if (this.notFound()) this.seo.apply({ title: 'Product not found', noindex: true });
        return;
      }

      this.seo.apply({
        title: product.seoTitle || product.name,
        description: product.seoDescription || product.shortDescription,
        path: `/products/${product.slug}`,
        image: product.imageUrl,
        type: 'product',
      });

      this.seo.setJsonLd('product', {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.name,
        description: product.shortDescription ?? product.description ?? undefined,
        sku: product.id,
        brand: product.manufacturer ? { '@type': 'Brand', name: product.manufacturer } : undefined,
        image: product.images.map((image) => image.src),
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: product.currency,
          lowPrice: (product.priceFromCents / 100).toFixed(2),
          highPrice: (product.priceToCents / 100).toFixed(2),
          offerCount: product.variants.length,
          availability: product.variants.some((v) => v.available)
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock',
          url: `${this.origin}/products/${product.slug}`,
        },
      });
    });
  }

  protected selectColor(color: string): void {
    this.selectedColor.set(color);
    this.resetFeedback();
  }

  protected selectSize(size: string): void {
    this.selectedSize.set(size);
    this.resetFeedback();
  }

  protected setQuantity(value: string): void {
    const parsed = Number.parseInt(value, 10);
    this.quantity.set(Number.isNaN(parsed) ? 1 : Math.min(Math.max(parsed, 1), MAX_QUANTITY_PER_LINE));
  }

  protected showImage(index: number): void {
    this.activeImageIndex.set(index);
  }

  protected addToCart(): void {
    const variant = this.selectedVariant();
    if (!variant || !variant.available) return;
    const problem = this.cart.add(variant.id, this.quantity());
    this.addError.set(problem);
    this.added.set(problem === null);
  }

  private resetFeedback(): void {
    this.addError.set(null);
    this.added.set(false);
  }
}
