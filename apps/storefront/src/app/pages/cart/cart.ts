import { Component, computed, effect, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiClient, apiErrorMessage } from '../../core/api';
import { Attribution } from '../../core/attribution';
import { CartStore, MAX_QUANTITY_PER_LINE } from '../../core/cart.store';
import { formatMoney } from '../../core/money';
import { Seo } from '../../core/seo';
import { SettingsStore } from '../../core/settings.store';

@Component({
  selector: 'app-cart',
  imports: [RouterLink],
  templateUrl: './cart.html',
  styleUrl: './cart.scss',
})
export class CartPage {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);
  private readonly attribution = inject(Attribution);
  private readonly settingsStore = inject(SettingsStore);

  protected readonly cart = inject(CartStore);
  protected readonly maxQuantity = MAX_QUANTITY_PER_LINE;
  protected readonly settings = this.settingsStore.settings;

  /** Shipping destination. Only offered when the store ships to more than one country. */
  protected readonly country = signal('US');
  protected readonly countries = computed(() => this.settings()?.shipping.map((s) => s.country) ?? []);

  /**
   * Prices, names and availability always come from the API: the cart itself
   * stores nothing but variant ids and quantities.
   */
  protected readonly validated = rxResource({
    // An empty cart has nothing to price: returning undefined skips the request.
    params: () => {
      const items = this.cart.items();
      return items.length === 0 ? undefined : { items, country: this.country() };
    },
    stream: ({ params }) => this.api.validateCart(params.items, params.country),
  });

  protected readonly lines = computed(() => (this.cart.isEmpty() ? [] : (this.validated.value()?.lines ?? [])));
  protected readonly summary = computed(() => (this.cart.isEmpty() ? null : (this.validated.value() ?? null)));

  protected readonly blockingIssues = computed(() => this.lines().filter((line) => line.issue !== null));

  protected readonly canCheckout = computed(() => {
    const summary = this.summary();
    return !!summary && summary.valid && summary.checkoutAvailable && !this.submitting();
  });

  protected readonly submitting = signal(false);
  protected readonly checkoutError = signal<string | null>(null);

  /** Reused across retries of the same cart so a double submit cannot double-charge. */
  private idempotencyKey: string | null = null;

  constructor() {
    this.seo.apply({
      title: 'Your cart',
      description: 'Review the shirts in your cart before checking out.',
      noindex: true,
    });

    // Any change to the cart is a different order, so the replay guard resets.
    effect(() => {
      this.cart.items();
      this.idempotencyKey = null;
    });
  }

  protected money(cents: number): string {
    return formatMoney(cents, this.summary()?.currency ?? this.settingsStore.currency());
  }

  protected updateQuantity(variantId: string, value: string): void {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isNaN(parsed)) this.cart.setQuantity(variantId, parsed);
  }

  protected remove(variantId: string): void {
    this.cart.remove(variantId);
  }

  protected checkout(): void {
    if (!this.canCheckout()) return;

    this.idempotencyKey ??= crypto.randomUUID();
    this.submitting.set(true);
    this.checkoutError.set(null);

    this.api
      .checkout({
        items: this.cart.items(),
        idempotencyKey: this.idempotencyKey,
        ...(this.attribution.forCheckout() ? { attribution: this.attribution.forCheckout() } : {}),
      })
      .subscribe({
        next: (response) => {
          // The payment page is hosted off-site (or the mock stand-in for it),
          // so this is a full navigation rather than a router navigation.
          location.assign(response.checkoutUrl);
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          this.checkoutError.set(apiErrorMessage(error, 'We could not start checkout. Please try again.'));
        },
      });
  }
}
