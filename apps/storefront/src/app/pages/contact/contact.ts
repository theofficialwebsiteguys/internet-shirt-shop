import { Component, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiClient, apiErrorMessage } from '../../core/api';
import { Seo } from '../../core/seo';
import { SettingsStore } from '../../core/settings.store';

/** Kept in step with SUPPORT_TOPICS in the API, which rejects anything else. */
const SUPPORT_TOPICS = [
  'Order status',
  'Sizing',
  'Returns or exchanges',
  'Damaged or incorrect item',
  'Wholesale or other',
  'Other',
] as const;

@Component({
  selector: 'app-contact',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './contact.html',
  styleUrl: './contact.scss',
})
export class Contact {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);
  private readonly fb = inject(FormBuilder);
  private readonly settingsStore = inject(SettingsStore);

  protected readonly topics = SUPPORT_TOPICS;
  protected readonly settings = this.settingsStore.settings;

  /** Owner-edited intro copy for this page, if any has been published. */
  protected readonly intro = rxResource({
    stream: () => this.api.page('contact'),
    id: 'contact-intro',
  });

  protected readonly submitting = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(120)]],
    email: ['', [Validators.required, Validators.email]],
    orderNumber: ['', [Validators.pattern(/^[A-Za-z0-9-]*$/), Validators.maxLength(40)]],
    topic: ['Order status', [Validators.required]],
    message: ['', [Validators.required, Validators.minLength(10), Validators.maxLength(5000)]],
    // Honeypot: a real person never sees this, so anything in it means a bot.
    website: [''],
  });

  constructor() {
    this.seo.apply({
      title: 'Contact us',
      description: 'Get in touch about an order, sizing, returns or anything else.',
      path: '/contact',
    });
  }

  protected submit(): void {
    if (this.submitting()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const value = this.form.getRawValue();
    this.submitting.set(true);
    this.error.set(null);

    this.api
      .contact({
        name: value.name,
        email: value.email,
        orderNumber: value.orderNumber || null,
        topic: value.topic,
        message: value.message,
        website: value.website,
      })
      .subscribe({
        next: () => {
          this.submitting.set(false);
          this.sent.set(true);
          this.form.reset({ topic: 'Order status' });
        },
        error: (err: unknown) => {
          this.submitting.set(false);
          this.error.set(apiErrorMessage(err, 'We could not send your message. Please try again.'));
        },
      });
  }
}
