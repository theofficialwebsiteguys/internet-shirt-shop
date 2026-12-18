import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { AdminApi } from '../admin-api';
import {
  badgeClass,
  centsToDollars,
  dollarsToCents,
  errorText,
  keepUnsaved,
  label,
  money,
  nullable,
  refillForm,
  sameAmount,
  when,
} from '../admin-format';
import { AdminStatus, useAdminTitle } from '../admin-layout';
import type { OrderDetailResponse } from '../admin-types';
import { Actions, Confirm, Notices } from '../admin-ui';

type AddressField = 'name' | 'line1' | 'line2' | 'city' | 'state' | 'postalCode' | 'country' | 'phone';

const SIMULATIONS = [
  { value: 'start_production', label: 'Start production' },
  { value: 'ship_partial', label: 'Ship part of the order' },
  { value: 'ship_all', label: 'Ship everything' },
  { value: 'deliver', label: 'Mark delivered' },
  { value: 'has_issues', label: 'Report a production issue' },
  { value: 'unfulfillable', label: 'Report unfulfillable' },
  { value: 'provider_cancel', label: 'Provider cancels' },
] as const;

const CANCELLABLE = new Set(['not_submitted', 'awaiting_approval', 'submitted', 'failed']);

@Component({
  selector: 'app-admin-order-detail',
  imports: [RouterLink, ReactiveFormsModule, FormsModule],
  templateUrl: './order-detail.html',
})
export class AdminOrderDetail {
  private readonly api = inject(AdminApi);
  private readonly confirm = inject(Confirm);
  private readonly fb = inject(FormBuilder);
  private readonly notices = inject(Notices);
  protected readonly actions = inject(Actions);
  protected readonly status = inject(AdminStatus);

  private readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { requireSync: true });

  protected readonly detail = rxResource({
    params: () => this.id() || undefined,
    stream: ({ params }) => this.api.get<OrderDetailResponse>(`/orders/${params}`),
  });

  protected readonly d = computed(() => (this.detail.hasValue() ? this.detail.value() : null));
  protected readonly order = computed(() => this.d()?.order ?? null);
  protected readonly currency = computed(() => this.order()?.currency ?? 'USD');
  protected readonly isLive = computed(() => this.order()?.mode === 'live');

  protected readonly canApprove = computed(() => {
    const d = this.d();
    return !!d && d.fulfillmentOrders.some((f) => f.submissionState === 'created' && f.status === 'awaiting_approval');
  });
  protected readonly canRetry = computed(() => {
    const o = this.order();
    if (!o || o.paymentStatus !== 'paid' || o.fulfillmentStatus === 'cancelled') return false;
    const created = this.d()?.fulfillmentOrders.some((f) => f.submissionState === 'created' && f.status !== 'cancelled' && f.status !== 'failed');
    return !created && (o.fulfillmentStatus === 'failed' || !!o.fulfillmentHoldReason || o.fulfillmentStatus === 'not_submitted');
  });
  protected readonly canCancel = computed(() => {
    const o = this.order();
    return !!o && CANCELLABLE.has(o.fulfillmentStatus);
  });
  protected readonly canSync = computed(() => !!this.d()?.fulfillmentOrders.some((f) => f.externalOrderId));
  protected readonly canSimulate = computed(
    () => this.status.devTools() && !!this.d()?.fulfillmentOrders.some((f) => f.provider === 'mock' && f.externalOrderId),
  );
  protected readonly refundable = computed(() => this.d()?.economics.refundableCents ?? 0);

  protected readonly simulations = SIMULATIONS;
  protected readonly simulation = signal<string>('ship_all');

  // ---- Forms ----------------------------------------------------------------------

  protected readonly refundForm = this.fb.nonNullable.group({
    amount: ['', [Validators.required]],
    reason: ['requested_by_customer'],
    note: ['', [Validators.maxLength(1000)]],
  });

  protected readonly cancelForm = this.fb.nonNullable.group({
    reason: ['', [Validators.maxLength(500)]],
    notifyCustomer: [true],
  });

  protected readonly addressForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(120)]],
    line1: ['', [Validators.required, Validators.maxLength(200)]],
    line2: ['', [Validators.maxLength(200)]],
    city: ['', [Validators.required, Validators.maxLength(100)]],
    state: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(50)]],
    postalCode: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(20)]],
    country: ['US', [Validators.required, Validators.pattern(/^[A-Za-z]{2}$/)]],
    phone: ['', [Validators.maxLength(40)]],
  });
  protected readonly editingAddress = signal(false);

  protected readonly notes = signal('');

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  // What the edit fields were last filled with, so a reload can tell unsaved edits apart.
  private loadedId = '';
  private loadedNotes: string | undefined;
  private loadedRefundAmount: string | undefined;

  constructor() {
    useAdminTitle('Order');
    effect(() => {
      const d = this.d();
      if (d) untracked(() => this.fill(d));
    });
  }

  /** Fills the edit fields from the order. Edits not saved yet survive a reload. */
  private fill(d: OrderDetailResponse): void {
    const o = d.order;
    const replace = o.id !== this.loadedId;
    this.loadedId = o.id;

    const notes = o.internalNotes ?? '';
    this.notes.set(keepUnsaved(this.notes(), replace ? undefined : this.loadedNotes, notes));
    this.loadedNotes = notes;

    const a = o.shippingAddress;
    refillForm(
      this.addressForm,
      {
        name: a?.name ?? o.customerName ?? '',
        line1: a?.line1 ?? '',
        line2: a?.line2 ?? '',
        city: a?.city ?? '',
        state: a?.state ?? '',
        postalCode: a?.postalCode ?? '',
        country: a?.country ?? 'US',
        phone: a?.phone ?? '',
      },
      // A closed address form always shows the address on file.
      replace || !this.editingAddress(),
    );

    const amount = centsToDollars(d.economics.refundableCents);
    const amountControl = this.refundForm.controls.amount;
    amountControl.setValue(keepUnsaved(amountControl.value, replace ? undefined : this.loadedRefundAmount, amount, sameAmount));
    this.loadedRefundAmount = amount;
  }

  /** Live orders need the order number typed out; mock and test orders a plain confirmation. */
  private typed(): string | null {
    return this.isLive() ? (this.order()?.orderNumber ?? null) : null;
  }

  private reload(): void {
    this.detail.reload();
    this.status.pause.reload();
  }

  // ---- Fulfillment actions ------------------------------------------------------

  protected async approve(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const ok = await this.confirm.ask({
      title: `Send ${o.orderNumber} to production?`,
      message: this.isLive()
        ? 'The print provider will start printing this order and charge your Printify account for it. This cannot be undone once production starts.'
        : 'The order is released to production at the provider.',
      details: o.items.map((i) => `${i.quantity} × ${i.productName} (${i.colorName}, ${i.size})`),
      confirmLabel: 'Approve production',
      danger: this.isLive(),
      requireText: this.typed(),
    });
    if (!ok) return;
    if (await this.actions.run('approve', this.api.post(`/orders/${o.id}/approve-production`, { confirm: true }), 'Sent to production.')) {
      this.reload();
    }
  }

  protected async retry(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const ok = await this.confirm.ask({
      title: `Submit ${o.orderNumber} to the provider again?`,
      message:
        'The store first checks whether the provider already has this order, so a duplicate is not created. If it does not, a new submission is made.',
      confirmLabel: 'Submit again',
      requireText: this.typed(),
    });
    if (!ok) return;
    if (await this.actions.run('retry', this.api.post(`/orders/${o.id}/retry-fulfillment`, { confirm: true }), 'Submission queued.')) {
      this.reload();
    }
  }

  protected async cancel(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const { reason, notifyCustomer } = this.cancelForm.getRawValue();
    const ok = await this.confirm.ask({
      title: `Cancel fulfillment for ${o.orderNumber}?`,
      message:
        'The order is cancelled at the print provider if it has not started production. This does not refund the customer: issue a refund separately.',
      details: [notifyCustomer ? 'The customer will be emailed that the order was cancelled.' : 'The customer will not be emailed.'],
      confirmLabel: 'Cancel fulfillment',
      danger: true,
      requireText: this.typed(),
    });
    if (!ok) return;
    const result = await this.actions.run<{ providerCancelled: boolean }>(
      'cancel',
      this.api.post(`/orders/${o.id}/cancel-fulfillment`, { confirm: true, notifyCustomer, reason: nullable(reason) }),
      (r) => (r.providerCancelled ? 'Cancelled at the provider.' : 'Fulfillment cancelled.'),
    );
    if (result) this.reload();
  }

  protected async sync(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const result = await this.actions.run<{ queued: number }>('sync', this.api.post(`/orders/${o.id}/sync`, {}), 'Refresh from the provider queued. Reload in a few seconds.');
    if (result) setTimeout(() => this.detail.reload(), 3000);
  }

  protected async simulate(): Promise<void> {
    const o = this.order();
    if (!o) return;
    if (await this.actions.run('simulate', this.api.devPost(`/fulfillment/${o.id}/simulate`, { action: this.simulation() }), 'Simulated provider update applied.')) {
      this.reload();
    }
  }

  // ---- Money ---------------------------------------------------------------------

  protected async refund(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const { amount, reason, note } = this.refundForm.getRawValue();
    const cents = dollarsToCents(amount);
    if (cents === null || cents <= 0) {
      this.refundForm.controls.amount.setErrors({ amount: true });
      this.refundForm.markAllAsTouched();
      return;
    }
    if (cents > this.refundable()) {
      this.refundForm.controls.amount.setErrors({ max: true });
      this.refundForm.markAllAsTouched();
      return;
    }
    const ok = await this.confirm.ask({
      title: `Refund ${money(cents, o.currency)} to the customer?`,
      message: this.isLive()
        ? 'The money goes back to the customer’s card through Stripe. Refunds cannot be reversed. Stripe does not return its processing fee.'
        : 'This is a non-live order, so no real money moves.',
      details: [
        `Order ${o.orderNumber}, paid ${money(o.totalCents, o.currency)}`,
        `Already refunded: ${money(o.refundedCents, o.currency)}`,
        'Refunding does not cancel fulfillment. Cancel it separately if the order should not ship.',
      ],
      confirmLabel: `Refund ${money(cents, o.currency)}`,
      danger: true,
      requireText: this.typed(),
    });
    if (!ok) return;
    const result = await this.actions.run(
      'refund',
      this.api.post(`/orders/${o.id}/refunds`, {
        confirm: true,
        amountCents: cents,
        reason: reason || null,
        note: nullable(note),
      }),
      `Refund of ${money(cents, o.currency)} created.`,
    );
    if (result) {
      // Back to the loaded amount, so the reload fills in what is still refundable.
      this.refundForm.reset({ amount: this.loadedRefundAmount ?? '', reason: 'requested_by_customer', note: '' });
      this.reload();
    }
  }

  protected refundError(): string | null {
    const c = this.refundForm.controls.amount;
    if (!c.touched || !c.errors) return null;
    if (c.errors['max']) return `At most ${money(this.refundable(), this.currency())} can be refunded.`;
    return 'Enter an amount such as 25.99.';
  }

  // ---- Customer communication and records ----------------------------------------

  protected async resend(emailId: string, type: string): Promise<void> {
    const o = this.order();
    if (!o) return;
    const ok = await this.confirm.ask({
      title: 'Send this email again?',
      message: `A new copy of the "${label(type)}" email is sent to the customer.`,
      confirmLabel: 'Send again',
    });
    if (!ok) return;
    if (await this.actions.run('resend', this.api.post(`/orders/${o.id}/emails/${emailId}/resend`, {}), 'Email queued.')) {
      setTimeout(() => this.detail.reload(), 2000);
    }
  }

  protected async rotateTracking(): Promise<void> {
    const o = this.order();
    if (!o) return;
    const ok = await this.confirm.ask({
      title: 'Replace the tracking link?',
      message:
        'The link in emails already sent will stop working. Use this if a customer shared their link by mistake. The new link is shown here; send it to the customer yourself.',
      confirmLabel: 'Replace link',
      danger: true,
    });
    if (!ok) return;
    if (await this.actions.run('rotate', this.api.post(`/orders/${o.id}/rotate-tracking-link`, { confirm: true }), 'Tracking link replaced.')) {
      this.detail.reload();
    }
  }

  protected async copyTrackingLink(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      this.notices.success('Tracking link copied.');
    } catch {
      this.notices.warning('Could not copy automatically. Select the link and copy it by hand.');
    }
  }

  protected async saveNotes(): Promise<void> {
    const o = this.order();
    if (!o) return;
    if (await this.actions.run('notes', this.api.patch(`/orders/${o.id}/notes`, { internalNotes: nullable(this.notes()) }), 'Notes saved.')) {
      this.detail.reload();
    }
  }

  protected async saveAddress(): Promise<void> {
    const o = this.order();
    if (!o) return;
    if (this.addressForm.invalid) {
      this.addressForm.markAllAsTouched();
      return;
    }
    const v = this.addressForm.getRawValue();
    const body = {
      name: v.name.trim(),
      line1: v.line1.trim(),
      line2: nullable(v.line2),
      city: v.city.trim(),
      state: v.state.trim(),
      postalCode: v.postalCode.trim(),
      country: v.country.trim().toUpperCase(),
      phone: nullable(v.phone),
    };
    if (await this.actions.run('address', this.api.patch(`/orders/${o.id}/shipping-address`, body), 'Shipping address updated.')) {
      this.editingAddress.set(false);
      this.detail.reload();
    }
  }

  /** Closes the address form and puts back the address on file. */
  protected cancelAddress(): void {
    this.editingAddress.set(false);
    const d = this.d();
    if (d) this.fill(d);
  }

  protected invalidAddress(name: AddressField): boolean {
    const c = this.addressForm.controls[name];
    return c.invalid && c.touched;
  }

  protected auditData(data: unknown): string {
    if (!data || (typeof data === 'object' && Object.keys(data as object).length === 0)) return '';
    try {
      return JSON.stringify(data);
    } catch {
      return '';
    }
  }
}
