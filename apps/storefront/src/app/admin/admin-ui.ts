import { Component, ElementRef, Injectable, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Observable, firstValueFrom } from 'rxjs';
import { errorText } from './admin-format';

// ---------------------------------------------------------------------------------
// Confirmation dialog
// ---------------------------------------------------------------------------------

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Extra lines shown as a list, e.g. what exactly will happen. */
  details?: string[];
  confirmLabel?: string;
  /** Red confirm button for money-moving or irreversible actions. */
  danger?: boolean;
  /**
   * When set, the confirm button stays disabled until this exact text is typed.
   * Used for live orders, where a mistaken click costs real money.
   */
  requireText?: string | null;
}

/**
 * Asks the admin to confirm an action. Every refund, cancellation, production
 * approval and similar action goes through here before the request is sent; the
 * API additionally refuses those requests without `confirm: true`.
 */
@Injectable({ providedIn: 'root' })
export class Confirm {
  readonly request = signal<ConfirmOptions | null>(null);
  private resolver: ((answer: boolean) => void) | null = null;

  ask(options: ConfirmOptions): Promise<boolean> {
    this.resolver?.(false);
    this.request.set(options);
    return new Promise<boolean>((resolve) => (this.resolver = resolve));
  }

  answer(value: boolean): void {
    const resolve = this.resolver;
    this.resolver = null;
    this.request.set(null);
    resolve?.(value);
  }
}

@Component({
  selector: 'app-confirm-host',
  imports: [FormsModule],
  template: `
    <dialog #dialog class="dialog" aria-labelledby="confirm-title" (cancel)="cancel($event)">
      @if (confirm.request(); as req) {
        <form (submit)="accept($event)">
          <div class="dialog__body">
            <h2 id="confirm-title">{{ req.title }}</h2>
            <p class="pre-line">{{ req.message }}</p>
            @if (req.details?.length) {
              <ul>
                @for (line of req.details; track $index) {
                  <li>{{ line }}</li>
                }
              </ul>
            }
            @if (req.requireText) {
              <div class="field">
                <label for="confirm-typed">Type <strong>{{ req.requireText }}</strong> to confirm</label>
                <input
                  id="confirm-typed"
                  class="input"
                  name="typed"
                  autocomplete="off"
                  [ngModel]="typed()"
                  (ngModelChange)="typed.set($event)"
                />
              </div>
            }
          </div>
          <div class="dialog__actions">
            <button type="button" class="btn btn--secondary" (click)="confirm.answer(false)">Cancel</button>
            <button type="submit" class="btn" [class.btn--danger]="req.danger" [disabled]="!canConfirm()">
              {{ req.confirmLabel ?? 'Confirm' }}
            </button>
          </div>
        </form>
      }
    </dialog>
  `,
})
export class ConfirmHost {
  protected readonly confirm = inject(Confirm);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly typed = signal('');

  protected readonly canConfirm = computed(() => {
    const req = this.confirm.request();
    if (!req) return false;
    return !req.requireText || this.typed().trim() === req.requireText;
  });

  constructor() {
    effect(() => {
      const open = this.confirm.request() !== null;
      const el = this.dialog().nativeElement;
      if (open && !el.open) {
        this.typed.set('');
        el.showModal();
      } else if (!open && el.open) {
        el.close();
      }
    });
  }

  protected accept(event: Event): void {
    event.preventDefault();
    if (this.canConfirm()) this.confirm.answer(true);
  }

  protected cancel(event: Event): void {
    event.preventDefault();
    this.confirm.answer(false);
  }
}

// ---------------------------------------------------------------------------------
// Notices (success and error messages after an action)
// ---------------------------------------------------------------------------------

export interface Notice {
  id: number;
  kind: 'success' | 'error' | 'warning';
  text: string;
}

@Injectable({ providedIn: 'root' })
export class Notices {
  readonly items = signal<Notice[]>([]);
  private nextId = 1;

  success(text: string): void {
    const id = this.push('success', text);
    setTimeout(() => this.dismiss(id), 6000);
  }

  error(text: string): void {
    this.push('error', text);
  }

  warning(text: string): void {
    this.push('warning', text);
  }

  dismiss(id: number): void {
    this.items.update((list) => list.filter((n) => n.id !== id));
  }

  clear(): void {
    this.items.set([]);
  }

  private push(kind: Notice['kind'], text: string): number {
    const id = this.nextId++;
    // Keep the list short: the newest message is the one that matters.
    this.items.update((list) => [...list.slice(-2), { id, kind, text }]);
    return id;
  }
}

@Component({
  selector: 'app-notices',
  template: `
    <div class="admin-notices" aria-live="polite">
      @for (n of notices.items(); track n.id) {
        <div class="notice" [class.notice--success]="n.kind === 'success'" [class.notice--error]="n.kind === 'error'" [class.notice--warning]="n.kind === 'warning'" [attr.role]="n.kind === 'error' ? 'alert' : 'status'">
          <div class="row">
            <span class="spacer pre-line">{{ n.text }}</span>
            <button type="button" class="btn btn--ghost btn--small" (click)="notices.dismiss(n.id)" aria-label="Dismiss message">Dismiss</button>
          </div>
        </div>
      }
    </div>
  `,
})
export class NoticesHost {
  protected readonly notices = inject(Notices);
}

// ---------------------------------------------------------------------------------
// Running an action: one at a time, with the outcome reported as a notice
// ---------------------------------------------------------------------------------

@Injectable({ providedIn: 'root' })
export class Actions {
  private readonly notices = inject(Notices);

  /** Key of the action in progress, so its button can show a busy state. */
  readonly busy = signal<string | null>(null);

  /**
   * Sends one request. Returns the response, or null if it failed (the error has
   * already been shown) or another action was still running.
   */
  async run<T>(key: string, request: Observable<T>, success?: string | ((result: T) => string)): Promise<T | null> {
    if (this.busy()) return null;
    this.busy.set(key);
    try {
      const result = await firstValueFrom(request);
      if (success) this.notices.success(typeof success === 'function' ? success(result) : success);
      return result;
    } catch (err) {
      this.notices.error(errorText(err));
      return null;
    } finally {
      this.busy.set(null);
    }
  }
}
