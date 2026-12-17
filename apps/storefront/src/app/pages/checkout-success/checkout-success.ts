import { Component, computed, effect, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiClient } from '../../core/api';
import { CartStore } from '../../core/cart.store';
import { formatMoney } from '../../core/money';
import { Seo } from '../../core/seo';
import { SettingsStore } from '../../core/settings.store';

@Component({
  selector: 'app-checkout-success',
  imports: [RouterLink],
  templateUrl: './checkout-success.html',
  styleUrl: './checkout-success.scss',
})
export class CheckoutSuccess {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);
  private readonly cart = inject(CartStore);
  private readonly settingsStore = inject(SettingsStore);

  protected readonly settings = this.settingsStore.settings;

  private readonly queryParams = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly sessionId = computed(() => this.queryParams().get('session_id'));

  protected readonly order = rxResource({
    params: () => this.sessionId() ?? undefined,
    stream: ({ params }) => this.api.checkoutStatus(params),
  });

  protected readonly isPaid = computed(() => {
    const status = this.order.value()?.paymentStatus;
    return status === 'paid' || status === 'partially_refunded' || status === 'refunded';
  });

  /** Payment confirmation can lag the redirect by a moment while the webhook lands. */
  protected readonly isPending = computed(() => this.order.value()?.paymentStatus === 'pending');

  constructor() {
    this.seo.apply({ title: 'Order confirmed', noindex: true });

    // The order is placed, so the cart has served its purpose.
    effect(() => {
      if (this.isPaid()) this.cart.clear();
    });
  }

  protected money(cents: number): string {
    return formatMoney(cents, this.order.value()?.currency ?? this.settingsStore.currency());
  }
}
