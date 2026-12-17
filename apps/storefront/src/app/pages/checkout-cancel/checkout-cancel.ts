import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CartStore } from '../../core/cart.store';
import { Seo } from '../../core/seo';

@Component({
  selector: 'app-checkout-cancel',
  imports: [RouterLink],
  templateUrl: './checkout-cancel.html',
})
export class CheckoutCancel {
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);

  protected readonly cart = inject(CartStore);

  private readonly queryParams = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly orderNumber = computed(() => this.queryParams().get('order'));

  constructor() {
    this.seo.apply({ title: 'Checkout cancelled', noindex: true });
  }
}
