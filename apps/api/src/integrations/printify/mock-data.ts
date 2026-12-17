import type { PrintifyCatalogApi } from './printify.client.js';
import type { PrintifyPaginated, PrintifyProduct, PrintifyShop } from './printify.types.js';

/**
 * ============================  MOCK DATA  ============================
 * Sample catalog used ONLY for local development and automated tests.
 *
 * - Color names are a SAMPLE subset of Comfort Colors 1717 shades; the owner's real
 *   selection of ~11 colors will come from Printify on import.
 * - Variant ids (9xxxxx), product ids ("MOCK-...") and SKUs ("MOCK-...") are fabricated
 *   placeholders and must never be sent to the real Printify API.
 * - Costs are the owner's ESTIMATED production costs from the launch brief.
 * - Images are generated placeholder mockups (scripts/generate-mock-mockups.mjs), not
 *   real Printify mockups and not the approved Never Forget artwork.
 * =====================================================================
 */

export const MOCK_SHOP: PrintifyShop = { id: 990001, title: 'MOCK Printify Shop (sample data)', sales_channel: 'custom_integration' };

export const MOCK_COLORS = [
  { name: 'White', hex: '#F4F2EC' },
  { name: 'Black', hex: '#262626' },
  { name: 'Pepper', hex: '#55534F' },
  { name: 'Blue Jean', hex: '#5E7894' },
  { name: 'Ivory', hex: '#EDE5D0' },
  { name: 'Moss', hex: '#6A6E48' },
] as const;

export const MOCK_SIZES = ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'] as const;

/** Owner's estimated production cost by size (cents), from the launch brief. */
export const ESTIMATED_COST_BY_SIZE: Record<string, number> = {
  S: 1265, M: 1265, L: 1265, XL: 1265, '2XL': 1389, '3XL': 1603, '4XL': 1834,
};

/** Demonstrates that not every color is offered in every size. */
export const MOCK_UNAVAILABLE = new Set(['Moss|4XL', 'Ivory|4XL']);

export function slugifyColor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

export function mockImagePath(productKey: 'classic' | 'subtle', color: string, view: 'front' | 'back'): string {
  return `/assets/products/mock/${productKey}/${slugifyColor(color)}-${view}.svg`;
}

function buildMockPrintifyProduct(key: 'classic' | 'subtle', idBase: number): PrintifyProduct {
  const colorValues = MOCK_COLORS.map((c, i) => ({ id: idBase + 100 + i, title: c.name, colors: [c.hex] }));
  const sizeValues = MOCK_SIZES.map((s, i) => ({ id: idBase + 200 + i, title: s }));
  const variants = [] as PrintifyProduct['variants'];
  let n = 0;
  for (const color of colorValues) {
    for (const size of sizeValues) {
      n++;
      const enabled = !MOCK_UNAVAILABLE.has(`${color.title}|${size.title}`);
      variants.push({
        id: idBase + 1000 + n,
        sku: `MOCK-${key.toUpperCase()}-${slugifyColor(color.title).toUpperCase()}-${size.title}`,
        cost: ESTIMATED_COST_BY_SIZE[size.title]!,
        price: 0,
        title: `${color.title} / ${size.title}`,
        grams: 200,
        is_enabled: enabled,
        is_available: true,
        options: [color.id, size.id],
      });
    }
  }
  const images: PrintifyProduct['images'] = [];
  for (const color of colorValues) {
    const ids = variants.filter((v) => v.options[0] === color.id && v.is_enabled).map((v) => v.id);
    images.push({ src: mockImagePath(key, color.title, 'front'), variant_ids: ids, position: 'front', is_default: color.title === 'White' });
    images.push({ src: mockImagePath(key, color.title, 'back'), variant_ids: ids, position: 'back', is_default: false });
  }
  return {
    id: `MOCK-${key.toUpperCase()}-PRODUCT`,
    title: key === 'classic' ? 'MOCK Never Forget. Classic Tee (sample Printify product)' : 'MOCK Never Forget. Subtle Tee (sample Printify product)',
    description: 'Sample product returned by the mock Printify client for local development.',
    options: [
      { name: 'Colors', type: 'color', values: colorValues },
      { name: 'Sizes', type: 'size', values: sizeValues },
    ],
    variants,
    images,
    blueprint_id: 0,
    print_provider_id: 0,
    visible: true,
    is_locked: false,
    shop_id: MOCK_SHOP.id,
    updated_at: '2026-12-01 00:00:00+00:00',
  };
}

export const MOCK_PRINTIFY_PRODUCTS: PrintifyProduct[] = [
  buildMockPrintifyProduct('classic', 900000),
  buildMockPrintifyProduct('subtle', 910000),
];

/** Read-only mock catalog used when PRINTIFY_API_TOKEN is not configured (development only). */
export class MockPrintifyCatalogClient implements PrintifyCatalogApi {
  readonly isMock = true;
  constructor(private readonly products: PrintifyProduct[] = MOCK_PRINTIFY_PRODUCTS) {}

  async listShops(): Promise<PrintifyShop[]> {
    return [MOCK_SHOP];
  }

  async listProducts(_shopId: string, page = 1, limit = 50): Promise<PrintifyPaginated<PrintifyProduct>> {
    const start = (page - 1) * limit;
    return {
      current_page: page,
      data: this.products.slice(start, start + limit),
      last_page: Math.max(1, Math.ceil(this.products.length / limit)),
      per_page: limit,
      total: this.products.length,
    };
  }

  async listAllProducts(): Promise<PrintifyProduct[]> {
    return structuredClone(this.products);
  }

  async getProduct(_shopId: string, productId: string): Promise<PrintifyProduct> {
    const p = this.products.find((x) => x.id === productId);
    if (!p) throw Object.assign(new Error(`Mock product ${productId} not found`), { status: 404 });
    return structuredClone(p);
  }
}
