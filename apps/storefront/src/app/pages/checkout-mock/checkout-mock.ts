import { Component, computed, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiClient, apiErrorMessage } from '../../core/api';
import { formatMoney } from '../../core/money';
import { Seo } from '../../core/seo';

/**
 * Stand-in for the hosted Stripe Checkout page, used while the API runs with
 * `PAYMENTS_MODE=mock`. It collects the same details Stripe would and hands them
 * to the development-only mock endpoints. No card details are asked for or
 * accepted, because no payment is taken.
 */
@Component({
  selector: 'app-checkout-mock',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './checkout-mock.html',
  styleUrl: './checkout-mock.scss',
})
export class CheckoutMock {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);
  private readonly fb = inject(FormBuilder);

  private readonly queryParams = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly sessionId = computed(() => this.queryParams().get('session_id'));

  protected readonly session = rxResource({
    params: () => this.sessionId() ?? undefined,
    stream: ({ params }) => this.api.mockCheckout(params),
  });

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    name: ['', [Validators.required, Validators.maxLength(120)]],
    line1: ['', [Validators.required, Validators.maxLength(200)]],
    line2: ['', [Validators.maxLength(200)]],
    city: ['', [Validators.required, Validators.maxLength(100)]],
    state: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(50)]],
    postalCode: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(20)]],
    country: ['US', [Validators.required]],
  });

  constructor() {
    this.seo.apply({ title: 'Simulated checkout', noindex: true });
  }

  protected money(cents: number): string {
    return formatMoney(cents, this.session.value()?.currency ?? 'USD');
  }

  protected pay(): void {
    const sessionId = this.sessionId();
    if (!sessionId || this.submitting()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const value = this.form.getRawValue();
    this.submitting.set(true);
    this.error.set(null);

    this.api
      .completeMockCheckout(sessionId, {
        email: value.email,
        name: value.name,
        address: {
          line1: value.line1,
          line2: value.line2 || null,
          city: value.city,
          state: value.state,
          postalCode: value.postalCode,
          country: value.country,
        },
      })
      .subscribe({
        next: (response) => location.assign(response.redirectUrl),
        error: (err: unknown) => {
          this.submitting.set(false);
          this.error.set(apiErrorMessage(err, 'The simulated payment could not be completed.'));
        },
      });
  }

  protected abandon(outcome: 'fail' | 'expire'): void {
    const sessionId = this.sessionId();
    if (!sessionId || this.submitting()) return;
    this.submitting.set(true);
    this.error.set(null);

    this.api.abandonMockCheckout(sessionId, outcome).subscribe({
      next: (response) => location.assign(response.redirectUrl),
      error: (err: unknown) => {
        this.submitting.set(false);
        this.error.set(apiErrorMessage(err));
      },
    });
  }
}
