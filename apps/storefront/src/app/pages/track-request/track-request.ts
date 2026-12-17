import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiClient, apiErrorMessage } from '../../core/api';
import { Seo } from '../../core/seo';

/**
 * Asks the API to email a tracking link. The response is deliberately identical
 * whether or not the details match an order, so this page must never imply that
 * an order was found.
 */
@Component({
  selector: 'app-track-request',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './track-request.html',
})
export class TrackRequest {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);
  private readonly fb = inject(FormBuilder);

  protected readonly submitting = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    orderNumber: ['', [Validators.required, Validators.pattern(/^[A-Za-z0-9-]+$/), Validators.maxLength(40)]],
  });

  constructor() {
    this.seo.apply({
      title: 'Track your order',
      description: 'Request a tracking link for an order.',
      // Linked from the footer, but kept out of search results alongside the
      // tracking pages themselves.
      noindex: true,
    });
  }

  protected submit(): void {
    if (this.submitting()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const { email, orderNumber } = this.form.getRawValue();
    this.submitting.set(true);
    this.error.set(null);

    this.api.requestTrackingLink(email, orderNumber).subscribe({
      next: () => {
        this.submitting.set(false);
        this.sent.set(true);
      },
      error: (err: unknown) => {
        this.submitting.set(false);
        this.error.set(apiErrorMessage(err, 'We could not send a tracking link just now. Please try again shortly.'));
      },
    });
  }
}
