import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { day, errorText, lastDayOf, money } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { AttributionReport, LabelledTotal } from '../admin-types';
import { RangeFilter, defaultReportFilter, filterIsUsable, reportQuery } from './range-filter';

@Component({
  selector: 'app-admin-analytics',
  imports: [RangeFilter, RouterLink],
  template: `
    <div class="admin-head">
      <h1>Analytics</h1>
    </div>
    <p class="muted">
      Where paying customers came from, based on the campaign links (UTM parameters) and referrer recorded when they
      first and last visited before checkout. Sales totals and best sellers are on the
      <a routerLink="/admin">dashboard</a>.
    </p>

    <app-range-filter [(value)]="filter" />

    @if (report.error(); as err) {
      <div class="notice notice--error" role="alert"><p>{{ errorText(err) }}</p></div>
    }

    @if (report.hasValue()) {
      <p class="small muted">{{ day(report.value().range.from) }} to {{ lastDayOf(report.value().range.to) }}</p>
      <div class="columns columns--even">
        @for (group of groups(); track group.title) {
          <section class="card">
            <h2>{{ group.title }}</h2>
            @if (group.rows.length) {
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>{{ group.column }}</th><th class="num">Orders</th><th class="num">Revenue</th></tr></thead>
                  <tbody>
                    @for (row of group.rows; track row.label) {
                      <tr><td>{{ row.label }}</td><td class="num">{{ row.orders }}</td><td class="num">{{ money(row.revenueCents) }}</td></tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <p class="muted small">No paid orders in this period.</p>
            }
          </section>
        }
      </div>
    } @else if (report.isLoading()) {
      <p class="state" role="status">Loading…</p>
    }

    <section class="card">
      <h2>Advertising and analytics tags</h2>
      <p class="small">
        Google Analytics 4, Meta Pixel and TikTok Pixel IDs can be saved under
        <a routerLink="/admin/settings" [queryParams]="{ section: 'analytics' }">Settings → Analytics</a>.
        The storefront does not load these tags yet, so no data is sent to those services today. Attribution on this
        page is recorded by the store itself and never leaves it.
      </p>
    </section>
  `,
})
export class AdminAnalytics {
  private readonly api = inject(AdminApi);
  protected readonly filter = signal(defaultReportFilter());

  protected readonly report = rxResource({
    params: () => (filterIsUsable(this.filter()) ? reportQuery(this.filter()) : undefined),
    stream: ({ params }) => this.api.get<AttributionReport>('/analytics/attribution', params),
  });

  protected readonly groups = computed<Array<{ title: string; column: string; rows: LabelledTotal[] }>>(() => {
    if (!this.report.hasValue()) return [];
    const r = this.report.value();
    return [
      { title: 'By source', column: 'Source', rows: r.bySource },
      { title: 'By campaign', column: 'Source / campaign', rows: r.byCampaign },
      { title: 'By landing product', column: 'Product', rows: r.byLandingProduct },
      { title: 'By landing collection', column: 'Collection', rows: r.byLandingCollection },
      { title: 'By referring site', column: 'Referrer', rows: r.byReferrer },
    ];
  });

  protected readonly money = money;
  protected readonly day = day;
  protected readonly lastDayOf = lastDayOf;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Analytics');
  }
}
