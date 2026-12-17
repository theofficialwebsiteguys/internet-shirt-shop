import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import type { CartLineInput } from '@iss/shared-types';

const STORAGE_KEY = 'iss.cart.v1';

/** Mirrors the limits enforced by the API so the UI can stop short of a rejected request. */
export const MAX_LINES = 20;
export const MAX_QUANTITY_PER_LINE = 10;
export const MAX_TOTAL_UNITS = 50;

/**
 * The cart holds variant ids and quantities and nothing else. Prices, names and
 * availability always come back from `POST /api/cart/validate`, so a stale or
 * hand-edited localStorage entry can never misprice an order.
 */
@Injectable({ providedIn: 'root' })
export class CartStore {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly lines = signal<CartLineInput[]>(this.read());

  readonly items = this.lines.asReadonly();
  readonly count = computed(() => this.lines().reduce((total, line) => total + line.quantity, 0));
  readonly isEmpty = computed(() => this.lines().length === 0);

  /** Adds to an existing line when the variant is already in the cart. Returns why it failed, or null. */
  add(variantId: string, quantity = 1): string | null {
    const lines = this.lines();
    const existing = lines.find((line) => line.variantId === variantId);

    if (!existing && lines.length >= MAX_LINES) {
      return `A cart may contain at most ${MAX_LINES} different items.`;
    }
    const wanted = (existing?.quantity ?? 0) + quantity;
    if (wanted > MAX_QUANTITY_PER_LINE) {
      return `You can order up to ${MAX_QUANTITY_PER_LINE} of each item.`;
    }
    if (this.count() + quantity > MAX_TOTAL_UNITS) {
      return `A single order is limited to ${MAX_TOTAL_UNITS} items.`;
    }

    this.commit(
      existing
        ? lines.map((line) => (line.variantId === variantId ? { ...line, quantity: wanted } : line))
        : [...lines, { variantId, quantity }],
    );
    return null;
  }

  setQuantity(variantId: string, quantity: number): void {
    if (quantity <= 0) {
      this.remove(variantId);
      return;
    }
    const capped = Math.min(quantity, MAX_QUANTITY_PER_LINE);
    this.commit(this.lines().map((line) => (line.variantId === variantId ? { ...line, quantity: capped } : line)));
  }

  remove(variantId: string): void {
    this.commit(this.lines().filter((line) => line.variantId !== variantId));
  }

  clear(): void {
    this.commit([]);
  }

  private commit(lines: CartLineInput[]): void {
    this.lines.set(lines);
    if (!this.isBrowser) return;
    try {
      if (lines.length === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    } catch {
      // Private browsing or a full quota: the cart stays correct for this page view.
    }
  }

  /** Server renders always start empty; the browser rehydrates from storage. */
  private read(): CartLineInput[] {
    if (!this.isBrowser) return [];
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((line): line is CartLineInput =>
          !!line &&
          typeof line === 'object' &&
          typeof (line as CartLineInput).variantId === 'string' &&
          Number.isInteger((line as CartLineInput).quantity),
        )
        .map((line) => ({
          variantId: line.variantId,
          quantity: Math.min(Math.max(line.quantity, 1), MAX_QUANTITY_PER_LINE),
        }))
        .slice(0, MAX_LINES);
    } catch {
      return [];
    }
  }
}
