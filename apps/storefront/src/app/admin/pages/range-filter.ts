import { Component, computed, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ReportMode } from '../admin-types';

export interface ReportFilter {
  preset: '7' | '30' | '90' | '365' | 'custom';
  from: string;
  to: string;
  /** Empty lets the API choose: live orders in production, mock orders in development. */
  mode: ReportMode | '';
}

export function defaultReportFilter(): ReportFilter {
  return { preset: '30', from: '', to: '', mode: '' };
}

/**
 * Query parameters for the dashboard and attribution endpoints. Days are the owner's local
 * days: each bound is a local midnight sent as an exact instant (the API would read a bare
 * date as midnight UTC), and `tz` makes the daily trend group by local day too.
 */
export function reportQuery(filter: ReportFilter, timeZone = browserTimeZone(), now = new Date()): Record<string, string> {
  const query: Record<string, string> = {};
  if (filter.mode) query['mode'] = filter.mode;
  if (timeZone) query['tz'] = timeZone;
  if (filter.preset === 'custom') {
    const from = localMidnight(filter.from);
    // Inclusive end date: everything before the start of the following day.
    const to = localMidnight(filter.to, 1);
    if (from) query['from'] = from;
    if (to) query['to'] = to;
  } else {
    const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).toISOString();
    query['from'] = day(1 - Number(filter.preset));
    query['to'] = day(1);
  }
  return query;
}

/** Local midnight at the start of a YYYY-MM-DD day (plus `addDays`), as an ISO instant. */
function localMidnight(date: string, addDays = 0): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + addDays);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

@Component({
  selector: 'app-range-filter',
  imports: [FormsModule],
  template: `
    <div class="toolbar">
      <div class="field">
        <label for="range-preset">Period</label>
        <select id="range-preset" class="select" [ngModel]="value().preset" (ngModelChange)="patch({ preset: $event })">
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
          <option value="365">Last 12 months</option>
          <option value="custom">Custom dates</option>
        </select>
      </div>
      @if (value().preset === 'custom') {
        <div class="field">
          <label for="range-from">From</label>
          <input id="range-from" class="input" type="date" [ngModel]="value().from" (ngModelChange)="patch({ from: $event })" />
        </div>
        <div class="field">
          <label for="range-to">To</label>
          <input id="range-to" class="input" type="date" [ngModel]="value().to" (ngModelChange)="patch({ to: $event })" />
        </div>
      }
      <div class="field">
        <label for="range-mode">Orders</label>
        <select id="range-mode" class="select" [ngModel]="value().mode" (ngModelChange)="patch({ mode: $event })">
          <option value="">Default for this environment</option>
          <option value="live">Live</option>
          <option value="test">Stripe test</option>
          <option value="mock">Mock</option>
          <option value="all">All</option>
        </select>
      </div>
      @if (customInvalid()) {
        <span class="field-error" role="alert">Choose both dates, with "From" before "To".</span>
      }
    </div>
  `,
})
export class RangeFilter {
  readonly value = model.required<ReportFilter>();

  protected readonly customInvalid = computed(() => {
    const v = this.value();
    return v.preset === 'custom' && (!v.from || !v.to || v.from > v.to);
  });

  protected patch(change: Partial<ReportFilter>): void {
    this.value.update((v) => ({ ...v, ...change }));
  }
}

export function filterIsUsable(filter: ReportFilter): boolean {
  return filter.preset !== 'custom' || (!!filter.from && !!filter.to && filter.from <= filter.to);
}
