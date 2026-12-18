import { Component, computed, effect, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { AdminApi } from '../admin-api';
import { badgeClass, errorText, label, money, nullable, when } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { CustomerDetail } from '../admin-types';
import { Actions } from '../admin-ui';

@Component({
  selector: 'app-admin-customer-detail',
  imports: [FormsModule, RouterLink],
  template: `
    <p class="small"><a routerLink="/admin/customers">← All customers</a></p>

    @if (detail.error(); as err) {
      <div class="notice notice--error" role="alert"><p>{{ errorText(err) }}</p></div>
    }

    @if (data(); as d) {
      @let c = d.customer;
      <div class="admin-head">
        <h1>{{ c.fullName || c.email }}</h1>
        <span [class]="badgeClass(c.mode)">{{ label(c.mode) }}</span>
      </div>

      <div class="columns">
        <section class="card">
          <h2>Orders</h2>
          @if (d.orders.length) {
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>Order</th><th>Placed</th><th class="num">Total</th><th>Payment</th><th>Fulfillment</th></tr></thead>
                <tbody>
                  @for (o of d.orders; track o.id) {
                    <tr>
                      <td><a [routerLink]="['/admin/orders', o.id]">{{ o.orderNumber }}</a></td>
                      <td class="nowrap">{{ when(o.createdAt) }}</td>
                      <td class="num">
                        {{ money(o.totalCents, o.currency) }}
                        @if (o.refundedCents) {
                          <div class="small muted">−{{ money(o.refundedCents, o.currency) }} refunded</div>
                        }
                      </td>
                      <td><span [class]="badgeClass(o.paymentStatus)">{{ label(o.paymentStatus) }}</span></td>
                      <td><span [class]="badgeClass(o.fulfillmentStatus)">{{ label(o.fulfillmentStatus) }}</span></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="muted">No paid orders.</p>
          }
        </section>

        <div>
          <section class="card">
            <h2>Details</h2>
            <dl class="kv">
              <dt>Email</dt><dd><a [href]="'mailto:' + c.email">{{ c.email }}</a></dd>
              <dt>Phone</dt><dd>{{ c.phone ?? '—' }}</dd>
              <dt>First seen</dt><dd>{{ when(c.createdAt) }}</dd>
              <dt>Total spent</dt><dd>{{ money(d.totalSpentCents) }} <span class="small muted">after refunds</span></dd>
            </dl>
          </section>
          <section class="card">
            <h2>Internal notes</h2>
            <div class="field">
              <label for="customer-notes" class="visually-hidden">Internal notes</label>
              <textarea id="customer-notes" class="textarea" maxlength="5000" [ngModel]="notes()" (ngModelChange)="notes.set($event)"></textarea>
              <span class="hint">Never shown to the customer.</span>
            </div>
            <button type="button" class="btn btn--secondary btn--small" [disabled]="!!actions.busy()" (click)="saveNotes()">Save notes</button>
          </section>
        </div>
      </div>
    } @else if (detail.isLoading()) {
      <p class="state" role="status">Loading…</p>
    }
  `,
})
export class AdminCustomerDetail {
  private readonly api = inject(AdminApi);
  protected readonly actions = inject(Actions);
  private readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { requireSync: true });

  protected readonly detail = rxResource({
    params: () => this.id() || undefined,
    stream: ({ params }) => this.api.get<CustomerDetail>(`/customers/${params}`),
  });
  protected readonly data = computed(() => (this.detail.hasValue() ? this.detail.value() : null));
  protected readonly notes = signal('');

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Customer');
    effect(() => this.notes.set(this.data()?.customer.notes ?? ''));
  }

  protected async saveNotes(): Promise<void> {
    const id = this.id();
    if (await this.actions.run('notes', this.api.patch(`/customers/${id}/notes`, { notes: nullable(this.notes()) }), 'Notes saved.')) {
      this.detail.reload();
    }
  }
}
