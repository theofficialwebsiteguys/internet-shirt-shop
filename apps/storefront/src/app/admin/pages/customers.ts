import { Component, computed, effect, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { badgeClass, errorText, label, money, when } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { CustomerList } from '../admin-types';

const PAGE_SIZE = 25;

@Component({
  selector: 'app-admin-customers',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="admin-head">
      <h1>Customers</h1>
    </div>
    <p class="muted small">Customers are created automatically when they pay at checkout. There are no customer accounts or passwords.</p>

    <form class="toolbar" (ngSubmit)="apply()" role="search">
      <div class="field field--grow">
        <label for="customers-q">Search</label>
        <input id="customers-q" class="input" name="q" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Name or email" />
      </div>
      <div class="field">
        <label for="customers-mode">Type</label>
        <select id="customers-mode" class="select" name="mode" [ngModel]="mode()" (ngModelChange)="mode.set($event)">
          <option value="">Any</option>
          <option value="live">Live</option>
          <option value="test">Stripe test</option>
          <option value="mock">Mock</option>
        </select>
      </div>
      <button type="submit" class="btn btn--small">Apply</button>
    </form>

    @if (customers.error(); as err) {
      <div class="notice notice--error" role="alert"><p>{{ errorText(err) }}</p></div>
    }

    @if (customers.hasValue()) {
      @let list = customers.value();
      @if (list.customers.length) {
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>Customer</th><th>Type</th><th class="num">Orders</th><th class="num">Spent</th><th>Last order</th><th>First seen</th></tr>
            </thead>
            <tbody>
              @for (c of list.customers; track c.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/admin/customers', c.id]">{{ c.fullName || c.email }}</a>
                    @if (c.fullName) {
                      <div class="small muted">{{ c.email }}</div>
                    }
                  </td>
                  <td><span [class]="badgeClass(c.mode)">{{ label(c.mode) }}</span></td>
                  <td class="num">{{ c.orderCount }}</td>
                  <td class="num">{{ money(c.totalSpentCents) }}</td>
                  <td class="nowrap">{{ when(c.lastOrderAt) }}</td>
                  <td class="nowrap">{{ when(c.createdAt) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="pager">
          <button type="button" class="btn btn--secondary btn--small" [disabled]="page() <= 1" (click)="goTo(page() - 1)">Previous</button>
          <span>Page {{ list.page }} of {{ lastPage() }} · {{ list.total }} {{ list.total === 1 ? 'customer' : 'customers' }}</span>
          <button type="button" class="btn btn--secondary btn--small" [disabled]="page() >= lastPage()" (click)="goTo(page() + 1)">Next</button>
        </div>
      } @else {
        <p class="state">No customers found.</p>
      }
    } @else if (customers.isLoading()) {
      <p class="state" role="status">Loading…</p>
    }
  `,
})
export class AdminCustomers {
  private readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  protected readonly q = signal('');
  protected readonly mode = signal('');
  protected readonly page = computed(() => Math.max(1, Number(this.params().get('page') ?? '1') || 1));

  protected readonly customers = rxResource({
    params: () => ({
      q: this.params().get('q') ?? undefined,
      mode: this.params().get('mode') ?? undefined,
      page: this.page(),
      pageSize: PAGE_SIZE,
    }),
    stream: ({ params }) => this.api.get<CustomerList>('/customers', params),
  });

  protected readonly lastPage = computed(() =>
    this.customers.hasValue() ? Math.max(1, Math.ceil(this.customers.value().total / PAGE_SIZE)) : 1,
  );

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Customers');
    effect(() => {
      this.q.set(this.params().get('q') ?? '');
      this.mode.set(this.params().get('mode') ?? '');
    });
  }

  protected apply(): void {
    void this.router.navigate([], { queryParams: { q: this.q().trim() || null, mode: this.mode() || null, page: null } });
  }

  protected goTo(page: number): void {
    void this.router.navigate([], { queryParams: { page }, queryParamsHandling: 'merge' });
  }
}
