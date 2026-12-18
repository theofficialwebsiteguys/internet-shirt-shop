import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { badgeClass, day, errorText, label, lastDayOf, money, when } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { DashboardResponse } from '../admin-types';
import { RangeFilter, defaultReportFilter, filterIsUsable, reportQuery } from './range-filter';

@Component({
  selector: 'app-admin-dashboard',
  imports: [RouterLink, RangeFilter],
  template: `
    <div class="admin-head">
      <h1>Dashboard</h1>
      <span class="spacer"></span>
      <button type="button" class="btn btn--secondary btn--small" (click)="data.reload()">Refresh</button>
    </div>

    <app-range-filter [(value)]="filter" />

    @if (data.error(); as err) {
      <div class="notice notice--error" role="alert"><p>{{ errorText(err) }}</p></div>
    }

    @if (data.hasValue()) {
      @let d = data.value();
      <p class="small muted">
        {{ day(d.range.from) }} to {{ lastDayOf(d.range.to) }} · {{ modeLabel(d.range.mode) }} orders
      </p>

      @let ops = d.operations;
      @if (ops.attentionRequired || ops.pendingApprovals || ops.heldOrders || ops.failedFulfillment || ops.deadJobs) {
        <h2>Needs attention</h2>
        <div class="metrics">
          @if (ops.pendingApprovals) {
            <a class="metric metric--alert" routerLink="/admin/orders" [queryParams]="{ fulfillmentStatus: 'awaiting_approval' }">
              <span class="metric__label">Awaiting production approval</span>
              <span class="metric__value">{{ ops.pendingApprovals }}</span>
            </a>
          }
          @if (ops.heldOrders) {
            <a class="metric metric--alert" routerLink="/admin/integrations">
              <span class="metric__label">Held (fulfillment paused)</span>
              <span class="metric__value">{{ ops.heldOrders }}</span>
            </a>
          }
          @if (ops.failedFulfillment) {
            <a class="metric metric--alert" routerLink="/admin/orders" [queryParams]="{ fulfillmentStatus: 'failed' }">
              <span class="metric__label">Fulfillment failed</span>
              <span class="metric__value">{{ ops.failedFulfillment }}</span>
            </a>
          }
          @if (ops.attentionRequired) {
            <a class="metric metric--alert" routerLink="/admin/orders" [queryParams]="{ attention: 'true' }">
              <span class="metric__label">Orders needing attention</span>
              <span class="metric__value">{{ ops.attentionRequired }}</span>
            </a>
          }
          @if (ops.deadJobs) {
            <a class="metric metric--alert" routerLink="/admin/integrations">
              <span class="metric__label">Failed background jobs</span>
              <span class="metric__value">{{ ops.deadJobs }}</span>
            </a>
          }
        </div>
      }

      @let t = d.totals;
      <h2>Sales</h2>
      <div class="metrics">
        <div class="metric"><span class="metric__label">Orders</span><span class="metric__value">{{ t.orders }}</span></div>
        <div class="metric"><span class="metric__label">Units sold</span><span class="metric__value">{{ t.unitsSold }}</span></div>
        <div class="metric">
          <span class="metric__label">Product revenue</span><span class="metric__value">{{ money(t.grossProductRevenueCents) }}</span>
        </div>
        <div class="metric">
          <span class="metric__label">Shipping charged</span><span class="metric__value">{{ money(t.shippingRevenueCents) }}</span>
        </div>
        <div class="metric"><span class="metric__label">Discounts</span><span class="metric__value">{{ money(t.discountsCents) }}</span></div>
        <div class="metric"><span class="metric__label">Refunds</span><span class="metric__value">{{ money(t.refundsCents) }}</span></div>
        <div class="metric">
          <span class="metric__label">Net sales</span><span class="metric__value">{{ money(t.netSalesCents) }}</span>
          <span class="metric__note">Excludes sales tax collected</span>
        </div>
        <div class="metric">
          <span class="metric__label">Sales tax collected</span><span class="metric__value">{{ money(t.taxCollectedCents) }}</span>
        </div>
        <div class="metric">
          <span class="metric__label">Average order</span><span class="metric__value">{{ money(t.averageOrderValueCents) }}</span>
        </div>
      </div>

      <h2>Costs and contribution</h2>
      <div class="metrics">
        <div class="metric">
          <span class="metric__label">Production cost</span>
          <span class="metric__value">{{ money(t.actualProductionCostCents || t.estimatedProductionCostCents) }}</span>
          <span class="metric__note">Actual for {{ t.ordersWithActualProductionCost }} of {{ t.orders }} orders, estimated for the rest</span>
        </div>
        <div class="metric">
          <span class="metric__label">Fulfillment shipping</span>
          <span class="metric__value">{{ money(t.actualShippingCostCents || t.estimatedShippingCostCents) }}</span>
        </div>
        <div class="metric">
          <span class="metric__label">Processing fees</span>
          <span class="metric__value">{{ money(t.processingFeesCents) }}</span>
          @if (t.ordersWithUnknownProcessingFee) {
            <span class="metric__note">Not yet known for {{ t.ordersWithUnknownProcessingFee }} order(s)</span>
          }
        </div>
        <div class="metric">
          <span class="metric__label">Estimated contribution</span>
          <span class="metric__value">{{ money(t.estimatedContributionCents) }}</span>
          <span class="metric__note">Net sales minus production, shipping and known fees</span>
        </div>
        <div class="metric">
          <span class="metric__label">Confirmed contribution</span>
          <span class="metric__value">{{ money(t.confirmedContributionCents) }}</span>
          <span class="metric__note">{{ t.confirmedOrders }} order(s) with every cost confirmed</span>
        </div>
      </div>

      <div class="columns">
        <section class="card">
          <h2>Recent orders</h2>
          @if (d.recentOrders.length) {
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr><th>Order</th><th>Placed</th><th>Customer</th><th class="num">Total</th><th>Payment / fulfillment</th></tr>
                </thead>
                <tbody>
                  @for (o of d.recentOrders; track o.id) {
                    <tr>
                      <td class="nowrap"><a [routerLink]="['/admin/orders', o.id]">{{ o.orderNumber }}</a></td>
                      <td>{{ when(o.createdAt) }}</td>
                      <td>{{ o.customerName ?? '—' }}</td>
                      <td class="num">{{ money(o.totalCents) }}</td>
                      <td class="stack stack--tight">
                        <div><span [class]="badgeClass(o.paymentStatus)">{{ label(o.paymentStatus) }}</span></div>
                        <div><span [class]="badgeClass(o.fulfillmentStatus)">{{ label(o.fulfillmentStatus) }}</span></div>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="muted">No orders in this period.</p>
          }
        </section>

        <section class="card">
          <h2>Daily orders</h2>
          @if (d.trend.length) {
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>Day</th><th class="num">Orders</th><th class="num">Revenue</th></tr></thead>
                <tbody>
                  @for (row of trendNewestFirst(); track row.day) {
                    <tr><td>{{ day(row.day + 'T12:00:00') }}</td><td class="num">{{ row.orders }}</td><td class="num">{{ money(row.revenueCents) }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="muted">No orders in this period.</p>
          }
        </section>
      </div>

      <section class="card">
        <h2>Best sellers</h2>
        <div class="columns columns--even">
          @for (group of bestSellerGroups(); track group.title) {
            <div>
              <h3>{{ group.title }}</h3>
              @if (group.rows.length) {
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr><th>{{ group.column }}</th><th class="num">Units</th><th class="num">Revenue</th></tr></thead>
                    <tbody>
                      @for (row of group.rows; track row.label) {
                        <tr><td>{{ row.label }}</td><td class="num">{{ row.units }}</td><td class="num">{{ money(row.revenueCents) }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              } @else {
                <p class="muted small">Nothing sold yet.</p>
              }
            </div>
          }
        </div>
      </section>
    } @else if (data.isLoading()) {
      <p class="state" role="status">Loading…</p>
    }
  `,
})
export class AdminDashboard {
  private readonly api = inject(AdminApi);

  protected readonly filter = signal(defaultReportFilter());

  protected readonly data = rxResource({
    params: () => (filterIsUsable(this.filter()) ? reportQuery(this.filter()) : undefined),
    stream: ({ params }) => this.api.get<DashboardResponse>('/dashboard', params),
  });

  protected readonly trendNewestFirst = computed(() => (this.data.hasValue() ? [...this.data.value().trend].reverse() : []));

  protected readonly bestSellerGroups = computed(() => {
    if (!this.data.hasValue()) return [];
    const b = this.data.value().bestSellers;
    return [
      { title: 'Products', column: 'Product', rows: b.products },
      { title: 'Colors', column: 'Color', rows: b.colors },
      { title: 'Sizes', column: 'Size', rows: b.sizes },
    ];
  });

  protected readonly money = money;
  protected readonly when = when;
  protected readonly day = day;
  protected readonly lastDayOf = lastDayOf;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Dashboard');
  }

  protected modeLabel(mode: string): string {
    return mode === 'all' ? 'All' : mode === 'test' ? 'Stripe test' : label(mode);
  }
}
