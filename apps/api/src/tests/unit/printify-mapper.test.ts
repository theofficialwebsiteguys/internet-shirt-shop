import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MOCK_PRINTIFY_PRODUCTS } from '../../integrations/printify/mock-data.js';
import { mapPrintifyProduct, mapPrintifyStatus, normalizePrintifyOrder, verifyPrintifySignature } from '../../integrations/printify/printify.mapper.js';
import type { PrintifyProduct } from '../../integrations/printify/printify.types.js';

describe('Printify product mapping', () => {
  const product = MOCK_PRINTIFY_PRODUCTS[0]!;

  it('maps color and size by option type, not by position', () => {
    const swapped: PrintifyProduct = structuredClone(product);
    swapped.options.reverse();
    swapped.variants.forEach((v) => v.options.reverse());
    const a = mapPrintifyProduct(product);
    const b = mapPrintifyProduct(swapped);
    expect(b.variants.map((v) => `${v.colorName}/${v.size}`)).toEqual(a.variants.map((v) => `${v.colorName}/${v.size}`));
  });

  it('excludes disabled variants when importing and keeps cost in cents', () => {
    const all = mapPrintifyProduct(product);
    const enabled = mapPrintifyProduct(product, { enabledOnly: true });
    expect(enabled.variants.length).toBeLessThan(all.variants.length);
    expect(enabled.variants.every((v) => v.isEnabled)).toBe(true);
    expect(enabled.variants.find((v) => v.size === '2XL')?.costCents).toBe(1389);
  });

  it('does not offer combinations Printify does not provide', () => {
    const mapped = mapPrintifyProduct(product, { enabledOnly: true });
    expect(mapped.variants.some((v) => v.colorName === 'Moss' && v.size === '4XL')).toBe(false);
  });

  it('associates images with colors through variant ids', () => {
    const mapped = mapPrintifyProduct(product);
    const black = mapped.images.filter((i) => i.colorName === 'Black');
    expect(black.map((i) => i.view).sort()).toEqual(['back', 'front']);
  });
});

describe('Printify order normalization', () => {
  it('maps statuses and flags issues without moving progress backwards', () => {
    expect(mapPrintifyStatus('in-production', 'submitted').status).toBe('in_production');
    const issue = mapPrintifyStatus('has-issues', 'in_production');
    expect(issue.status).toBe('in_production');
    expect(issue.attention).toMatch(/issue/i);
  });

  it('treats a fulfilled order whose shipments are all delivered as delivered', () => {
    const n = normalizePrintifyOrder({
      id: 'o1',
      status: 'fulfilled',
      line_items: [{ id: 'l1', product_id: 'p', variant_id: 1, quantity: 1 }],
      shipments: [{ carrier: 'usps', number: '1', url: 'https://x', delivered_at: '2026-12-20 10:00:00+00:00', line_item_ids: ['l1'] }],
      metadata: { shop_order_id: 'ISS-100001' },
    });
    expect(n.status).toBe('delivered');
    expect(n.externalReference).toBe('ISS-100001');
  });
});

describe('Printify webhook signature', () => {
  const secret = 'whsec-test-printify';
  const body = Buffer.from(JSON.stringify({ id: 'evt1', type: 'order:updated', resource: { id: 'o1', type: 'order', data: null } }));
  const good = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  it('accepts a valid HMAC over the raw body', () => {
    expect(verifyPrintifySignature(body, good, secret)).toBe(true);
  });
  it('rejects tampering, wrong secrets, missing or malformed headers', () => {
    expect(verifyPrintifySignature(Buffer.from(body.toString().replace('o1', 'o2')), good, secret)).toBe(false);
    expect(verifyPrintifySignature(body, good, 'other-secret')).toBe(false);
    expect(verifyPrintifySignature(body, undefined, secret)).toBe(false);
    expect(verifyPrintifySignature(body, 'sha256=zz', secret)).toBe(false);
  });
});
