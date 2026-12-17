import { DatePipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiClient } from '../../core/api';
import { formatMoney } from '../../core/money';
import { Seo } from '../../core/seo';

/**
 * Order tracking. The token in the URL is the only credential, so this page is
 * marked noindex and the API returns the same response shape whether or not a
 * token matches.
 */
@Component({
  selector: 'app-track',
  imports: [RouterLink, DatePipe],
  templateUrl: './track.html',
  styleUrl: './track.scss',
})
export class TrackPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);

  private readonly params = toSignal(this.route.paramMap, { requireSync: true });

  protected readonly order = rxResource({
    params: () => this.params().get('token') ?? undefined,
    stream: ({ params }) => this.api.tracking(params),
  });

  protected readonly shipmentsWithTracking = computed(
    () => this.order.value()?.shipments.filter((shipment) => shipment.trackingUrl || shipment.trackingNumber) ?? [],
  );

  constructor() {
    this.seo.apply({ title: 'Order tracking', noindex: true });
  }

  protected money(cents: number): string {
    return formatMoney(cents, this.order.value()?.currency ?? 'USD');
  }
}
