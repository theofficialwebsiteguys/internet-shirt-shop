/** Formatting and parsing helpers shared by the admin screens. */
import { HttpErrorResponse } from '@angular/common/http';
import type { ApiErrorBody } from '@iss/shared-types';
import { formatMoney } from '../core/money';

export function money(cents: number | null | undefined, currency = 'USD'): string {
  if (cents === null || cents === undefined) return '—';
  return formatMoney(cents, currency);
}

const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export function when(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : dateTime.format(d);
}

export function day(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : dateOnly.format(d);
}

/** "25.99" or "$25.99" -> 2599. Returns null for anything that is not a sensible amount. */
export function dollarsToCents(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const text = String(input).trim().replace(/^\$/, '').replace(/,/g, '');
  if (text === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export function centsToDollars(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toFixed(2);
}

/** Text area with one entry per line <-> string array. */
export function linesToList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function listToLines(list: readonly string[] | null | undefined): string {
  return (list ?? []).join('\n');
}

/** Empty strings become null, which is how the API represents "not set". */
export function nullable(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

/** The API's own message, with any field-level details appended. */
export function errorText(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Could not reach the API. Check that it is running and reachable.';
    const body = error.error as ApiErrorBody | null;
    if (body && typeof body === 'object' && body.error?.message) {
      const details = Array.isArray(body.error.details)
        ? (body.error.details as Array<{ path?: string; message?: string }>)
            .map((d) => (d.path ? `${d.path}: ${d.message}` : d.message))
            .filter(Boolean)
        : [];
      return details.length ? `${body.error.message} (${details.join('; ')})` : body.error.message;
    }
    if (error.status === 429) return 'Too many requests. Wait a minute and try again.';
  }
  return fallback;
}

// ---- Status labels and badge styles ------------------------------------------------

const LABELS: Record<string, string> = {
  pending: 'Pending',
  paid: 'Paid',
  failed: 'Failed',
  expired: 'Expired',
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  disputed: 'Disputed',
  not_submitted: 'Not submitted',
  awaiting_approval: 'Awaiting approval',
  submitted: 'Submitted',
  in_production: 'In production',
  partially_shipped: 'Partially shipped',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  published: 'Published',
  draft: 'Draft',
  archived: 'Archived',
  ok: 'OK',
  todo: 'To do',
  warning: 'Check',
  sent: 'Sent',
  queued: 'Queued',
  processed: 'Processed',
  received: 'Received',
  ignored: 'Ignored',
  dead: 'Failed',
  completed: 'Completed',
  running: 'Running',
  succeeded: 'Succeeded',
  created: 'Created',
  in_flight: 'Submitting',
  unknown: 'Unknown',
  mock: 'Mock',
  test: 'Test',
  live: 'Live',
  missing: 'Missing',
  error: 'Error',
};

export function label(status: string | null | undefined): string {
  if (!status) return '—';
  return LABELS[status] ?? status.replace(/_/g, ' ');
}

const GOOD = new Set(['paid', 'delivered', 'shipped', 'published', 'ok', 'sent', 'processed', 'completed', 'succeeded', 'created']);
const WARN = new Set([
  'pending',
  'awaiting_approval',
  'partially_refunded',
  'partially_shipped',
  'draft',
  'todo',
  'warning',
  'queued',
  'received',
  'running',
  'in_flight',
  'unknown',
  'test',
  'mock',
]);
const BAD = new Set(['failed', 'disputed', 'dead', 'cancelled', 'expired', 'missing', 'error']);

export function badgeClass(status: string | null | undefined): string {
  if (!status) return 'badge';
  if (status === 'live') return 'badge badge--dark';
  if (GOOD.has(status)) return 'badge badge--ok';
  if (BAD.has(status)) return 'badge badge--error';
  if (WARN.has(status)) return 'badge badge--warn';
  return 'badge';
}

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'expired', 'partially_refunded', 'refunded', 'disputed'] as const;
export const FULFILLMENT_STATUSES = [
  'not_submitted',
  'awaiting_approval',
  'submitted',
  'in_production',
  'partially_shipped',
  'shipped',
  'delivered',
  'failed',
  'cancelled',
] as const;

/** The last day a report covers. Report ranges end at the midnight that starts the next day. */
export function lastDayOf(rangeEnd: string): string {
  return day(new Date(new Date(rangeEnd).getTime() - 1));
}

// ---- Refilling edit fields after a reload ----------------------------------------------
//
// Pages reload their data after every save or action. Edit fields are refilled from the
// fresh data, but a field the owner has changed and not saved yet keeps what they typed:
// saving one section must not wipe unsaved edits in another.

/** Structural comparison in which leaf values compare as text (form fields hold strings). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameValue(x[k], y[k]));
  }
  return String(a ?? '') === String(b ?? '');
}

/** Dollar amounts compare by value, so "27.5" and "27.50" are the same. */
export function sameAmount(a: string, b: string): boolean {
  return dollarsToCents(a) === dollarsToCents(b);
}

/**
 * What an edit field should hold once fresh data has loaded. `loaded` is what the field was
 * filled with last time. If the field still holds that (or already matches the fresh data),
 * it takes the fresh value; otherwise the owner changed it and has not saved it, so it stays.
 */
export function keepUnsaved<T>(current: T | undefined, loaded: T | undefined, fresh: T, same: (a: T, b: T) => boolean = sameValue): T {
  if (current === undefined || loaded === undefined) return fresh;
  return same(current, loaded) || same(current, fresh) ? fresh : current;
}

/** `keepUnsaved` for each entry of a record keyed by id. Ids missing from `fresh` are dropped. */
export function keepUnsavedEach<T>(
  current: Record<string, T>,
  loaded: Record<string, T> | undefined,
  fresh: Record<string, T>,
  same: (a: T, b: T) => boolean = sameValue,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, value] of Object.entries(fresh)) out[id] = keepUnsaved(current[id], loaded?.[id], value, same);
  return out;
}

const loadedFormValues = new WeakMap<object, unknown>();

/**
 * Refills a reactive form from fresh data unless it holds unsaved changes (see `keepUnsaved`).
 * Pass `replace` when the form now shows a different record, so nothing carries over.
 */
export function refillForm<T extends object>(form: { getRawValue(): unknown; reset(value: T): void }, fresh: T, replace = false): void {
  const loaded = loadedFormValues.get(form);
  loadedFormValues.set(form, fresh);
  const current = form.getRawValue();
  const unsaved = !replace && loaded !== undefined && !sameValue(current, loaded) && !sameValue(current, fresh);
  if (!unsaved) form.reset(fresh);
}
