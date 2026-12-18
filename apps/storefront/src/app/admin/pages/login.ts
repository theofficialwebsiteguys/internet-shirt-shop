import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { SettingsStore } from '../../core/settings.store';
import { AdminApi } from '../admin-api';
import { errorText } from '../admin-format';
import { useAdminTitle } from '../admin-layout';

/** Only same-app admin paths are accepted as a post-login destination. */
function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/admin') || value.startsWith('/admin/login') || value.includes('//')) return '/admin';
  return value;
}

@Component({
  selector: 'app-admin-login',
  imports: [ReactiveFormsModule],
  template: `
    <div class="login">
      <div class="login__card">
        <p class="login__store">{{ storeName() }}</p>
        <h1>Admin sign in</h1>

        @if (offline) {
          <div class="notice notice--warning" role="status">
            <p>The store API could not be reached. Check that it is running, then sign in again.</p>
          </div>
        }
        @if (error(); as message) {
          <div class="notice notice--error" role="alert">
            <p>{{ message }}</p>
          </div>
        }

        <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
          <div class="field">
            <label for="admin-email">Email</label>
            <input
              id="admin-email"
              class="input"
              type="email"
              formControlName="email"
              autocomplete="username"
              [attr.aria-invalid]="invalid('email')"
              aria-describedby="admin-email-error"
            />
            @if (invalid('email')) {
              <span id="admin-email-error" class="field-error">Enter your admin email address.</span>
            }
          </div>
          <div class="field">
            <label for="admin-password">Password</label>
            <input
              id="admin-password"
              class="input"
              type="password"
              formControlName="password"
              autocomplete="current-password"
              [attr.aria-invalid]="invalid('password')"
              aria-describedby="admin-password-error"
            />
            @if (invalid('password')) {
              <span id="admin-password-error" class="field-error">Enter your password.</span>
            }
          </div>
          <button type="submit" class="btn btn--block" [disabled]="submitting()">
            {{ submitting() ? 'Signing in…' : 'Sign in' }}
          </button>
        </form>
        <p class="small muted login__help">
          Admin accounts are created on the server with <code>admin:create</code>. There is no self sign-up.
        </p>
      </div>
    </div>
  `,
  styles: `
    .login {
      min-height: 100dvh;
      display: grid;
      place-items: center;
      background: var(--color-surface);
      padding: var(--space-4);
    }
    .login__card {
      width: min(420px, 100%);
      background: var(--color-background);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      padding: var(--space-6);
    }
    .login__store {
      font-weight: 900;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      font-size: var(--font-size-sm);
      color: var(--color-primary);
      margin-bottom: var(--space-2);
    }
    h1 {
      font-size: var(--font-size-xl);
    }
    .login__help {
      margin: var(--space-4) 0 0;
    }
  `,
})
export class AdminLogin {
  private readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly storeName = inject(SettingsStore).storeName;

  protected readonly offline = this.route.snapshot.queryParamMap.has('offline');
  private readonly next = safeNext(this.route.snapshot.queryParamMap.get('next'));

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
  });

  constructor() {
    useAdminTitle('Sign in');
    // Already signed in (for example, a bookmarked login page): go straight in.
    void this.api.restore().then(
      (user) => {
        if (user) void this.router.navigateByUrl(this.next);
      },
      () => undefined,
    );
  }

  protected invalid(name: 'email' | 'password'): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    const { email, password } = this.form.getRawValue();
    try {
      await firstValueFrom(this.api.login(email, password));
      await this.router.navigateByUrl(this.next);
    } catch (err) {
      this.error.set(errorText(err, 'Sign in failed. Please try again.'));
      this.form.controls.password.reset();
    } finally {
      this.submitting.set(false);
    }
  }
}
