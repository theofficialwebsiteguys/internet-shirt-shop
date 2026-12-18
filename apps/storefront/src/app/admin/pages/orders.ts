import { Component, computed, effect, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { FULFILLMENT_STATUSES, PAYMENT_STATUSES, badgeClass, errorText, label, money, when } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { OrderList } from '../admin-types';

const PAGE_SIZE = 25;

@Component({
  selector: 'app-admin-orders',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="admin-head">
      <h1>Orders</h1>
      <span class="spacer"></span>
      <button type="button" class="btn btn--secondary btn--small" (click)="orders.reload()">Refresh</button>
    </div>

    <form class="toolbar" (ngSubmit)="apply()" role="search">
      <div class="field field--grow">
        <label for="orders-q">Search</label>
        <input id="orders-q" class="input" name="q" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Order number, name or email" />
      </div>
      <div class="field">
        <label for="orders-payment">Payment</label>
        <select id="orders-payment" class="select" name="payment" [ngModel]="paymentStatus()" (ngModelChange)="paymentStatus.set($event)">
          <option value="">Any</option>
          @for (s of paymentStatuses; track s) {
            <option [value]="s">{{ label(s) }}</option>
          }
        </select>
      </div>
      <div class="field">
        <label for="orders-fulfillment">Fulfillment</label>
        <select id="orders-fulfillment" class="select" name="fulfillment" [ngModel]="fulfillmentStatus()" (ngModelChange)="fulfillmentStatus.set($event)">
          <option value="">Any</option>
          @for (s of fulfillmentStatuses; track s) {
            <option [value]="s">{{ label(s) }}</option>
          }
        </select>
      </div>
      <div class="field">
        <label for="orders-mode">Type</label>
        <select id="orders-mode" class="select" name="mode" [ngModel]="mode()" (ngModelChange)="mode.set($event)">
          <option value="">Any</option>
          <option value="live">Live</option>
          <option value="test">Stripe test</option>
          <option value="mock">Mock</option>
        </select>
      </div>
      <label class="checkbox">
        <input type="checkbox" name="attention" [ngModel]="attention()" (ngModelChange)="attention.set($event)" />
        Needs attention
      </label>
      <button type="submit" class="btn btn--small">Apply</button>
      <button type="button" class="btn btn--ghost btn--small" (click)="reset()">Clear</button>
    </form>

    @if (orders.error(); as err) {
      <div class="notice notice--error" role="alert"><p>{{ errorText(err) }}</p></div>
    }

    @if (orders.hasValue()) {
      @let list = orders.value();
      @if (list.orders.length) {
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Placed</th>
                <th>Customer</th>
                <th class="num">Items</th>
                <th class="num">Total</th>
                <th>Payment</th>
                <th>Fulfillment</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              @for (o of list.orders; track o.id) {
                <tr>
                  <td class="nowrap">
                    <a [routerLink]="['/admin/orders', o.id]">{{ o.orderNumber }}</a>
                    @if (o.mode !== 'live') {
                      <span [class]="badgeClass(o.mode)">{{ label(o.mode) }}</span>
                    }
                  </td>
                  <td class="nowrap">{{ when(o.createdAt) }}</td>
                  <td>
                    {{ o.customerName ?? '—' }}
                    @if (o.email) {
                      <div class="small muted">{{ o.email }}</div>
                    }
                  </td>
                  <td class="num">{{ o.units }}</td>
                  <td class="num">
                    {{ money(o.totalCents, o.currency) }}
                    @if (o.refundedCents) {
                      <div class="small muted">−{{ money(o.refundedCents, o.currency) }} refunded</div>
                    }
                  </td>
                  <td><span [class]="badgeClass(o.paymentStatus)">{{ label(o.paymentStatus) }}</span></td>
                  <td><span [class]="badgeClass(o.fulfillmentStatus)">{{ label(o.fulfillmentStatus) }}</span></td>
                  <td class="small">
                    @if (o.attention) {
                      <span class="badge badge--error">Attention</span> {{ o.attention }}
                    } @else if (o.holdReason) {
                      <span class="badge badge--warn">Held</span> {{ o.holdReason }}
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="pager">
          <button type="button" class="btn btn--secondary btn--small" [disabled]="page() <= 1" (click)="goTo(page() - 1)">Previous</button>
          <span>Page {{ list.page }} of {{ lastPage() }} · {{ list.total }} {{ list.total === 1 ? 'order' : 'orders' }}</span>
          <button type="button" class="btn btn--secondary btn--small" [disabled]="page() >= lastPage()" (click)="goTo(page() + 1)">Next</button>
        </div>
      } @else {
        <p class="state">No orders match these filters.</p>
      }
    } @else if (orders.isLoading()) {
      <p class="state" role="status">Loading…</p>
    }
  `,
})
export class AdminOrders {
  private readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  protected readonly paymentStatuses = PAYMENT_STATUSES;
  protected readonly fulfillmentStatuses = FULFILLMENT_STATUSES;

  // Form state, filled from the URL so filtered views can be bookmarked and linked to.
  protected readonly q = signal('');
  protected readonly paymentStatus = signal('');
  protected readonly fulfillmentStatus = signal('');
  protected readonly mode = signal('');
  protected readonly attention = signal(false);

  protected readonly page = computed(() => Math.max(1, Number(this.params().get('page') ?? '1') || 1));

  protected readonly orders = rxResource({
    params: () => {
      const p = this.params();
      return {
        q: p.get('q') ?? undefined,
        paymentStatus: p.get('paymentStatus') ?? undefined,
        fulfillmentStatus: p.get('fulfillmentStatus') ?? undefined,
        mode: p.get('mode') ?? undefined,
        attention: p.get('attention') === 'true' ? 'true' : undefined,
        page: this.page(),
        pageSize: PAGE_SIZE,
      };
    },
    stream: ({ params }) => this.api.get<OrderList>('/orders', params),
  });

  protected readonly lastPage = computed(() =>
    this.orders.hasValue() ? Math.max(1, Math.ceil(this.orders.value().total / PAGE_SIZE)) : 1,
  );

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Orders');
    effect(() => {
      const p = this.params();
      this.q.set(p.get('q') ?? '');
      this.paymentStatus.set(p.get('paymentStatus') ?? '');
      this.fulfillmentStatus.set(p.get('fulfillmentStatus') ?? '');
      this.mode.set(p.get('mode') ?? '');
      this.attention.set(p.get('attention') === 'true');
    });
  }

  protected apply(): void {
    void this.router.navigate([], {
      queryParams: {
        q: this.q().trim() || null,
        paymentStatus: this.paymentStatus() || null,
        fulfillmentStatus: this.fulfillmentStatus() || null,
        mode: this.mode() || null,
        attention: this.attention() ? 'true' : null,
        page: null,
      },
    });
  }

  protected reset(): void {
    void this.router.navigate([], { queryParams: {} });
  }

  protected goTo(page: number): void {
    void this.router.navigate([], { queryParams: { page }, queryParamsHandling: 'merge' });
  }
}
