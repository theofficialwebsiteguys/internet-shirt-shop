import { randomBytes } from 'node:crypto';
import { MOCK_PRINTIFY_PRODUCTS } from '../integrations/printify/mock-data.js';
import { PrintifyClient } from '../integrations/printify/printify.client.js';
import type { PrintifyCreateOrderInput, PrintifyOrder, PrintifyProduct } from '../integrations/printify/printify.types.js';

type Fault =
  | { kind: 'network-before'; match: RegExp; method: string }
  | { kind: 'network-after'; match: RegExp; method: string }
  | { kind: 'status'; match: RegExp; method: string; status: number; body?: unknown; headers?: Record<string, string> };

interface StoredOrder extends PrintifyOrder {
  external_id: string;
}

/**
 * In-memory stand-in for the Printify REST API, used through the real PrintifyClient (fetchImpl).
 * It follows the documented behaviour the application depends on: pagination envelopes,
 * duplicate external_id → 409 (code 8503) with the existing order, the external_id filter on
 * the orders list, and cancel only while on-hold. Faults can be injected per request.
 */
export class FakePrintify {
  readonly shopId = '424242';
  products: PrintifyProduct[];
  readonly orders = new Map<string, StoredOrder>();
  readonly requests: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }> = [];
  private faults: Array<Fault & { times: number }> = [];

  constructor(productCount = 2) {
    this.products = [];
    for (let i = 0; i < productCount; i++) {
      const base = structuredClone(MOCK_PRINTIFY_PRODUCTS[i % MOCK_PRINTIFY_PRODUCTS.length]!);
      base.id = `${(0x6650 + i).toString(16)}aa${'0'.repeat(14)}${i}`.slice(0, 24);
      base.title = `Test Printify Product ${i + 1}`;
      base.print_provider_id = 99;
      base.blueprint_id = 706;
      this.products.push(base);
    }
  }

  inject(fault: Fault, times = 1): void {
    this.faults.push({ ...fault, times });
  }

  client(): PrintifyClient {
    return new PrintifyClient({ token: 'test-token', baseUrl: 'https://printify.test', fetchImpl: this.fetch, minIntervalMs: 0, sleep: async () => {} });
  }

  count(method: string, pattern: RegExp): number {
    return this.requests.filter((r) => r.method === method && pattern.test(r.path)).length;
  }

  /** Simulates Printify progressing an order (as an admin in Printify, or production events). */
  update(orderId: string, fn: (o: StoredOrder) => void): void {
    const o = this.orders.get(orderId);
    if (!o) throw new Error(`fake order ${orderId} missing`);
    fn(o);
  }

  ship(orderId: string, lineIndexes: number[], delivered = false): void {
    this.update(orderId, (o) => {
      const ids = lineIndexes.map((i) => o.line_items[i]!.id!);
      o.shipments = [...(o.shipments ?? []), { carrier: 'usps', number: `9400${randomBytes(6).toString('hex')}`, url: 'https://tools.usps.com/go/TrackConfirmAction', delivered_at: delivered ? '2026-12-20 10:00:00+00:00' : null, line_item_ids: ids }];
      for (const i of lineIndexes) o.line_items[i]!.status = 'fulfilled';
      o.status = o.line_items.every((li) => li.status === 'fulfilled') ? 'fulfilled' : 'partially-fulfilled';
    });
  }

  private json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const path = url.pathname + url.search;
    this.requests.push({ method, path, body, headers });

    const fault = this.faults.find((f) => f.times > 0 && f.method === method && f.match.test(url.pathname));
    if (fault) fault.times--;
    if (fault?.kind === 'network-before') throw new TypeError('fetch failed (simulated network error)');
    if (fault?.kind === 'status') return this.json(fault.status, fault.body ?? { message: `simulated ${fault.status}` }, fault.headers);

    if (headers['authorization'] !== 'Bearer test-token') return this.json(401, { message: 'Unauthenticated' });
    const response = this.route(method, url, body);
    if (fault?.kind === 'network-after') throw new TypeError('The operation was aborted due to timeout (simulated, after the request was applied)');
    return response;
  };

  private route(method: string, url: URL, body: unknown): Response {
    const p = url.pathname;
    let m: RegExpMatchArray | null;
    if (method === 'GET' && p === '/v1/shops.json') return this.json(200, [{ id: Number(this.shopId), title: 'Test shop', sales_channel: 'custom_integration' }]);

    if ((m = p.match(/^\/v1\/shops\/(\d+)\/products\.json$/)) && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? 1);
      const limit = Math.min(50, Number(url.searchParams.get('limit') ?? 10));
      const data = this.products.slice((page - 1) * limit, page * limit);
      return this.json(200, { current_page: page, data, last_page: Math.max(1, Math.ceil(this.products.length / limit)), per_page: limit, total: this.products.length });
    }
    if ((m = p.match(/^\/v1\/shops\/\d+\/products\/([^/]+)\.json$/)) && method === 'GET') {
      const product = this.products.find((x) => x.id === m![1]);
      return product ? this.json(200, product) : this.json(404, { message: 'Not found' });
    }
    if (p.match(/^\/v1\/shops\/\d+\/orders\/shipping\.json$/) && method === 'POST') {
      const lines = (body as PrintifyCreateOrderInput).line_items;
      const units = lines.reduce((s, l) => s + l.quantity, 0);
      return this.json(200, { standard: 475 + Math.max(0, units - 1) * 240, express: 1500 });
    }
    if (p.match(/^\/v1\/shops\/\d+\/orders\.json$/) && method === 'POST') {
      const input = body as PrintifyCreateOrderInput;
      const dup = [...this.orders.values()].find((o) => o.external_id === input.external_id);
      if (dup) return this.json(409, { status: 'error', code: 8503, message: 'Order with this external_id already exists', order: { id: dup.id } });
      const id = randomBytes(12).toString('hex');
      const order: StoredOrder = {
        id,
        external_id: input.external_id,
        status: 'on-hold',
        metadata: { shop_order_id: input.external_id, shop_order_label: input.label, order_type: 'api' },
        line_items: input.line_items.map((li, i) => ({
          id: `${id}-li${i}`,
          product_id: li.product_id,
          variant_id: li.variant_id,
          quantity: li.quantity,
          cost: 1265 * li.quantity,
          shipping_cost: i === 0 ? 475 : 240,
          status: 'on-hold',
          metadata: { external_id: li.external_id },
        })),
        total_price: input.line_items.reduce((s, li) => s + 1265 * li.quantity, 0),
        total_shipping: 475 + Math.max(0, input.line_items.reduce((s, l) => s + l.quantity, 0) - 1) * 240,
        total_tax: 0,
        shipments: [],
        created_at: '2026-12-17 12:00:00+00:00',
      };
      this.orders.set(id, order);
      return this.json(200, { id });
    }
    if (p.match(/^\/v1\/shops\/\d+\/orders\.json$/) && method === 'GET') {
      const ext = url.searchParams.get('external_id');
      const data = [...this.orders.values()].filter((o) => !ext || o.external_id === ext);
      return this.json(200, { current_page: 1, data, last_page: 1, per_page: 10, total: data.length });
    }
    if ((m = p.match(/^\/v1\/shops\/\d+\/orders\/([^/]+)\.json$/)) && method === 'GET') {
      const o = this.orders.get(m[1]!);
      return o ? this.json(200, o) : this.json(404, { message: 'Not found' });
    }
    if ((m = p.match(/^\/v1\/shops\/\d+\/orders\/([^/]+)\/send_to_production\.json$/)) && method === 'POST') {
      const o = this.orders.get(m[1]!);
      if (!o) return this.json(404, { message: 'Not found' });
      if (o.status !== 'on-hold') return this.json(400, { message: `Order is ${o.status}` });
      o.status = 'sending-to-production';
      o.sent_to_production_at = '2026-12-17 12:05:00+00:00';
      return this.json(200, { id: o.id });
    }
    if ((m = p.match(/^\/v1\/shops\/\d+\/orders\/([^/]+)\/cancel\.json$/)) && method === 'POST') {
      const o = this.orders.get(m[1]!);
      if (!o) return this.json(404, { message: 'Not found' });
      if (!['on-hold', 'payment-not-received'].includes(o.status)) return this.json(400, { message: 'Order cannot be canceled in its current status' });
      o.status = 'canceled';
      return this.json(200, o);
    }
    return this.json(404, { message: `No fake route for ${method} ${p}` });
  }
}
