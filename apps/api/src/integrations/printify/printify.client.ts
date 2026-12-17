import { logger } from '../../utils/logger.js';
import type {
  PrintifyCreateOrderInput,
  PrintifyOrder,
  PrintifyPaginated,
  PrintifyProduct,
  PrintifyShippingQuote,
  PrintifyShop,
  PrintifyWebhook,
} from './printify.types.js';

/**
 * Printify API client for one owner-controlled merchant account (Personal Access Token).
 *
 * Safety properties:
 * - Client-side pacing below the documented 600 requests/minute limit.
 * - GET requests retry on 429/5xx/network errors with backoff (and honour Retry-After if sent).
 * - POST requests that create chargeable resources are NEVER retried here. Their failures are
 *   classified as `ambiguous` when the outcome is unknown, so callers reconcile before retrying.
 */

export class PrintifyApiError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
    public readonly code: number | null,
    public readonly body: unknown,
    /** True when the request may or may not have taken effect (timeout, network error, 5xx). */
    public readonly ambiguous: boolean,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'PrintifyApiError';
  }
}

export interface PrintifyClientOptions {
  token: string;
  baseUrl?: string;
  userAgent?: string;
  fetchImpl?: typeof fetch;
  /** Minimum spacing between requests. 120ms ~= 500 req/min, under the 600/min limit. */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Common read/write surface, implemented by the real client and the mock catalog client. */
export interface PrintifyCatalogApi {
  readonly isMock: boolean;
  listShops(): Promise<PrintifyShop[]>;
  listProducts(shopId: string, page?: number, limit?: number): Promise<PrintifyPaginated<PrintifyProduct>>;
  listAllProducts(shopId: string, onPage?: () => Promise<void>): Promise<PrintifyProduct[]>;
  getProduct(shopId: string, productId: string): Promise<PrintifyProduct>;
}

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PrintifyClient implements PrintifyCatalogApi {
  readonly isMock = false;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextSlot = 0;

  constructor(private readonly opts: PrintifyClientOptions) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.printify.com').replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.minIntervalMs = opts.minIntervalMs ?? 120;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 4;
    this.sleep = opts.sleep ?? sleepDefault;
  }

  private async pace(): Promise<void> {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
    if (wait > 0) await this.sleep(wait);
  }

  private async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, opts: { retry?: boolean } = {}): Promise<T> {
    const retry = opts.retry ?? method === 'GET';
    let attempt = 0;
    for (;;) {
      attempt++;
      await this.pace();
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.opts.token}`,
            'User-Agent': this.opts.userAgent ?? 'InternetShirtShop (Node.js)',
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json;charset=utf-8' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (retry && attempt <= this.maxRetries) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new PrintifyApiError(`Printify ${method} ${path} failed: ${message}`, null, null, null, method !== 'GET', true);
      }

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }

      const parsed = await res.json().catch(() => null) as { code?: number; message?: string; error?: string } | null;
      const status = res.status;
      const retryable = status === 429 || status >= 500;
      if (retry && retryable && attempt <= this.maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoff(attempt);
        logger.warn('Printify request throttled or failed; retrying', { method, path, status, attempt, delay });
        await this.sleep(delay);
        continue;
      }
      const message = parsed?.message ?? parsed?.error ?? `HTTP ${status}`;
      throw new PrintifyApiError(
        `Printify ${method} ${path} returned ${status}: ${message}`,
        status,
        typeof parsed?.code === 'number' ? parsed.code : null,
        parsed,
        // A 5xx on a write may have been applied server-side.
        method !== 'GET' && status >= 500,
        retryable,
      );
    }
  }

  private backoff(attempt: number): number {
    return Math.min(30_000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
  }

  // ---- Shops ----------------------------------------------------------------
  listShops(): Promise<PrintifyShop[]> {
    return this.request('GET', '/v1/shops.json');
  }

  // ---- Products -------------------------------------------------------------
  listProducts(shopId: string, page = 1, limit = 50): Promise<PrintifyPaginated<PrintifyProduct>> {
    return this.request('GET', `/v1/shops/${encodeURIComponent(shopId)}/products.json?page=${page}&limit=${Math.min(50, limit)}`);
  }

  async listAllProducts(shopId: string, onPage?: () => Promise<void>): Promise<PrintifyProduct[]> {
    const all: PrintifyProduct[] = [];
    let page = 1;
    for (;;) {
      const res = await this.listProducts(shopId, page, 50);
      all.push(...res.data);
      if (onPage) await onPage();
      if (!res.last_page || page >= res.last_page || res.data.length === 0) break;
      page++;
      if (page > 200) throw new Error('Printify product pagination exceeded 200 pages; aborting.');
    }
    return all;
  }

  getProduct(shopId: string, productId: string): Promise<PrintifyProduct> {
    return this.request('GET', `/v1/shops/${encodeURIComponent(shopId)}/products/${encodeURIComponent(productId)}.json`);
  }

  // ---- Orders ---------------------------------------------------------------
  calculateShipping(shopId: string, body: Pick<PrintifyCreateOrderInput, 'line_items' | 'address_to'>): Promise<PrintifyShippingQuote> {
    // Read-only calculation; safe to retry.
    return this.request('POST', `/v1/shops/${encodeURIComponent(shopId)}/orders/shipping.json`, body, { retry: true });
  }

  /** Creates a chargeable order. Never retried automatically. */
  createOrder(shopId: string, body: PrintifyCreateOrderInput): Promise<{ id: string }> {
    return this.request('POST', `/v1/shops/${encodeURIComponent(shopId)}/orders.json`, body, { retry: false });
  }

  getOrder(shopId: string, orderId: string): Promise<PrintifyOrder> {
    return this.request('GET', `/v1/shops/${encodeURIComponent(shopId)}/orders/${encodeURIComponent(orderId)}.json`);
  }

  listOrders(shopId: string, params: { page?: number; limit?: number; status?: string; externalId?: string } = {}): Promise<PrintifyPaginated<PrintifyOrder>> {
    const q = new URLSearchParams();
    q.set('page', String(params.page ?? 1));
    q.set('limit', String(Math.min(50, params.limit ?? 50)));
    if (params.status) q.set('status', params.status);
    if (params.externalId) q.set('external_id', params.externalId);
    return this.request('GET', `/v1/shops/${encodeURIComponent(shopId)}/orders.json?${q.toString()}`);
  }

  /** Reconciliation lookup: the documented `external_id` filter on the orders list. */
  async findOrderByExternalId(shopId: string, externalId: string): Promise<PrintifyOrder | null> {
    const res = await this.listOrders(shopId, { externalId, limit: 10 });
    // Exact match only: never adopt an order unless Printify echoes back our external_id
    // (returned as metadata.shop_order_id), even if the filter were to be ignored.
    return res.data.find((o) => String(o.metadata?.shop_order_id ?? '') === externalId) ?? null;
  }

  sendToProduction(shopId: string, orderId: string): Promise<{ id: string }> {
    return this.request('POST', `/v1/shops/${encodeURIComponent(shopId)}/orders/${encodeURIComponent(orderId)}/send_to_production.json`, {}, { retry: false });
  }

  /** Only accepted by Printify while the order is "on-hold" or "payment-not-received". */
  cancelOrder(shopId: string, orderId: string): Promise<PrintifyOrder> {
    return this.request('POST', `/v1/shops/${encodeURIComponent(shopId)}/orders/${encodeURIComponent(orderId)}/cancel.json`, {}, { retry: false });
  }

  // ---- Webhooks -------------------------------------------------------------
  listWebhooks(shopId: string): Promise<PrintifyWebhook[]> {
    return this.request('GET', `/v1/shops/${encodeURIComponent(shopId)}/webhooks.json`);
  }

  createWebhook(shopId: string, topic: string, url: string, secret: string): Promise<PrintifyWebhook> {
    return this.request('POST', `/v1/shops/${encodeURIComponent(shopId)}/webhooks.json`, { topic, url, secret }, { retry: false });
  }

  deleteWebhook(shopId: string, webhookId: string, host: string): Promise<unknown> {
    return this.request('DELETE', `/v1/shops/${encodeURIComponent(shopId)}/webhooks/${encodeURIComponent(webhookId)}.json?host=${encodeURIComponent(host)}`, undefined, { retry: false });
  }
}
