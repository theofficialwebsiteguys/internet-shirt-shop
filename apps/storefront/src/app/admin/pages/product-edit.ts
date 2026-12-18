import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { ProductDetail } from '@iss/shared-types';
import { map } from 'rxjs';
import { AdminApi } from '../admin-api';
import {
  badgeClass,
  centsToDollars,
  dollarsToCents,
  errorText,
  keepUnsavedEach,
  label,
  linesToList,
  listToLines,
  money,
  nullable,
  refillForm,
  sameAmount,
  when,
} from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { AdminCollection, AdminImage, AdminProduct, AdminProductResponse, AdminVariant } from '../admin-types';
import { Actions, Confirm, Notices } from '../admin-ui';

interface VariantEdit {
  price: string;
  isActive: boolean;
}

const sameVariantEdit = (a: VariantEdit, b: VariantEdit): boolean => sameAmount(a.price, b.price) && a.isActive === b.isActive;

interface ImageEdit {
  alt: string;
  colorName: string;
  view: 'front' | 'back' | 'other';
  displayOrder: string;
  isHidden: boolean;
}

@Component({
  selector: 'app-admin-product-edit',
  imports: [RouterLink, ReactiveFormsModule, FormsModule],
  templateUrl: './product-edit.html',
})
export class AdminProductEdit {
  private readonly api = inject(AdminApi);
  private readonly confirm = inject(Confirm);
  private readonly notices = inject(Notices);
  private readonly fb = inject(FormBuilder);
  protected readonly actions = inject(Actions);

  private readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { requireSync: true });

  protected readonly detail = rxResource({
    params: () => this.id() || undefined,
    stream: ({ params }) => this.api.get<AdminProductResponse>(`/products/${params}`),
  });
  protected readonly collections = rxResource({ stream: () => this.api.get<AdminCollection[]>('/collections') });

  protected readonly product = computed(() => (this.detail.hasValue() ? this.detail.value().product : null));
  protected readonly check = computed(() => (this.detail.hasValue() ? this.detail.value().publishCheck : null));
  protected readonly collectionList = computed(() => (this.collections.hasValue() ? this.collections.value() : []));

  // ---- Copy and merchandising ------------------------------------------------------

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(160)]],
    shortName: ['', [Validators.maxLength(80)]],
    slug: ['', [Validators.required, Validators.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), Validators.maxLength(120)]],
    shortDescription: ['', [Validators.maxLength(500)]],
    description: ['', [Validators.maxLength(10000)]],
    collectionId: [''],
    manufacturer: ['', [Validators.maxLength(80)]],
    garmentModel: ['', [Validators.maxLength(40)]],
    garmentType: ['', [Validators.maxLength(80)]],
    material: ['', [Validators.maxLength(200)]],
    fit: ['', [Validators.maxLength(200)]],
    fabricWeight: ['', [Validators.maxLength(120)]],
    careInstructions: [''],
    features: [''],
    isFeatured: [false],
    displayOrder: [0, [Validators.min(0), Validators.max(10000)]],
    collectionDisplayOrder: [0, [Validators.min(0), Validators.max(10000)]],
    seoTitle: ['', [Validators.maxLength(70)]],
    seoDescription: ['', [Validators.maxLength(170)]],
  });

  // ---- Pricing and variants --------------------------------------------------------

  /** Sizes in garment order, with the price most variants of that size currently have. */
  protected readonly sizes = computed(() => {
    const variants = (this.product()?.variants ?? []).filter((v) => !v.removedAt);
    const bySize = new Map<string, { rank: number; prices: Map<number, number> }>();
    for (const v of variants) {
      const entry = bySize.get(v.size) ?? { rank: v.sizeRank, prices: new Map<number, number>() };
      entry.prices.set(v.priceCents, (entry.prices.get(v.priceCents) ?? 0) + 1);
      bySize.set(v.size, entry);
    }
    return [...bySize.entries()]
      .sort((a, b) => a[1].rank - b[1].rank)
      .map(([size, e]) => {
        const common = [...e.prices.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
        return { size, priceCents: common, mixed: e.prices.size > 1 };
      });
  });
  protected readonly sizePrices = signal<Record<string, string>>({});
  protected readonly saveAsDefault = signal(false);

  protected readonly variantGroups = computed(() => {
    const groups = new Map<string, AdminVariant[]>();
    for (const v of this.product()?.variants ?? []) {
      const list = groups.get(v.colorName) ?? [];
      list.push(v);
      groups.set(v.colorName, list);
    }
    return [...groups.entries()].map(([color, variants]) => ({
      color,
      hex: variants[0]?.colorHex ?? null,
      variants: variants.sort((a, b) => a.sizeRank - b.sizeRank),
    }));
  });
  protected readonly variantEdits = signal<Record<string, VariantEdit>>({});
  protected readonly changedVariants = computed(() => {
    const edits = this.variantEdits();
    return (this.product()?.variants ?? []).filter((v) => {
      const e = edits[v.id];
      return e && (dollarsToCents(e.price) !== v.priceCents || e.isActive !== v.isActive);
    }).length;
  });

  // ---- Images ----------------------------------------------------------------------

  protected readonly images = computed(() => [...(this.product()?.images ?? [])].sort((a, b) => a.displayOrder - b.displayOrder));
  protected readonly colorNames = computed(() => this.variantGroups().map((g) => g.color));
  protected readonly imageEdits = signal<Record<string, ImageEdit>>({});
  protected readonly newImage = this.fb.nonNullable.group({
    src: ['', [Validators.required, Validators.pattern(/^(https:\/\/\S+|\/assets\/[A-Za-z0-9/_\-.]+)$/)]],
    alt: ['', [Validators.maxLength(200)]],
    view: ['front' as 'front' | 'back' | 'other'],
    colorName: [''],
  });

  // ---- Preview ---------------------------------------------------------------------

  protected readonly previewOpen = signal(false);
  protected readonly preview = rxResource({
    params: () => (this.previewOpen() ? this.id() : undefined),
    stream: ({ params }) => this.api.get<ProductDetail>(`/products/${params}/preview`),
  });

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  // What the edit fields were last filled with, so a reload can tell unsaved edits apart.
  private loadedId = '';
  private loadedVariants: Record<string, VariantEdit> | undefined;
  private loadedImages: Record<string, ImageEdit> | undefined;
  private loadedSizePrices: Record<string, string> | undefined;

  constructor() {
    useAdminTitle('Edit product');
    effect(() => {
      const p = this.product();
      if (p) untracked(() => this.fill(p));
    });
  }

  /** Fills the edit fields from the product. Edits not saved yet survive a reload. */
  private fill(p: AdminProduct): void {
    const replace = p.id !== this.loadedId;
    this.loadedId = p.id;
    refillForm(
      this.form,
      {
        name: p.name,
        shortName: p.shortName ?? '',
        slug: p.slug,
        shortDescription: p.shortDescription ?? '',
        description: p.description ?? '',
        collectionId: p.collectionId ?? '',
        manufacturer: p.manufacturer ?? '',
        garmentModel: p.garmentModel ?? '',
        garmentType: p.garmentType ?? '',
        material: p.material ?? '',
        fit: p.fit ?? '',
        fabricWeight: p.fabricWeight ?? '',
        careInstructions: listToLines(p.careInstructions),
        features: listToLines(p.features),
        isFeatured: p.isFeatured,
        displayOrder: p.displayOrder,
        collectionDisplayOrder: p.collectionDisplayOrder,
        seoTitle: p.seoTitle ?? '',
        seoDescription: p.seoDescription ?? '',
      },
      replace,
    );

    const variants: Record<string, VariantEdit> = {};
    for (const v of p.variants) variants[v.id] = { price: centsToDollars(v.priceCents), isActive: v.isActive };
    this.variantEdits.set(keepUnsavedEach(this.variantEdits(), replace ? undefined : this.loadedVariants, variants, sameVariantEdit));
    this.loadedVariants = variants;

    const images: Record<string, ImageEdit> = {};
    for (const i of p.images) {
      images[i.id] = {
        alt: i.alt ?? '',
        colorName: i.colorName ?? '',
        view: i.view,
        displayOrder: String(i.displayOrder),
        isHidden: i.isHidden,
      };
    }
    this.imageEdits.set(keepUnsavedEach(this.imageEdits(), replace ? undefined : this.loadedImages, images));
    this.loadedImages = images;

    const prices: Record<string, string> = {};
    for (const s of this.sizes()) prices[s.size] = centsToDollars(s.priceCents);
    this.sizePrices.set(keepUnsavedEach(this.sizePrices(), replace ? undefined : this.loadedSizePrices, prices, sameAmount));
    this.loadedSizePrices = prices;
  }

  private reload(): void {
    this.detail.reload();
    if (this.previewOpen()) this.preview.reload();
  }

  // ---- Status --------------------------------------------------------------------------

  protected async setStatus(status: 'published' | 'draft' | 'archived'): Promise<void> {
    const p = this.product();
    if (!p) return;
    const warnings = this.check()?.warnings ?? [];
    const copy = {
      published: {
        title: `Publish "${p.name}"?`,
        message: 'The product appears in the store and customers can buy it straight away.',
        confirmLabel: 'Publish',
      },
      draft: {
        title: `Unpublish "${p.name}"?`,
        message: 'The product disappears from the store. Existing orders are not affected.',
        confirmLabel: 'Unpublish',
      },
      archived: {
        title: `Archive "${p.name}"?`,
        message: 'The product is hidden from the store and from import targets. You can restore it later as a draft.',
        confirmLabel: 'Archive',
      },
    }[status];
    const ok = await this.confirm.ask({ ...copy, details: status === 'published' ? warnings : undefined });
    if (!ok) return;
    if (await this.actions.run('status', this.api.post(`/products/${p.id}/status`, { status }), `Product is now ${label(status).toLowerCase()}.`)) {
      this.reload();
    }
  }

  protected async sync(): Promise<void> {
    const p = this.product();
    if (!p) return;
    if (await this.actions.run('sync', this.api.post(`/products/${p.id}/sync`, {}), 'Refreshed from Printify.')) {
      this.reload();
    }
  }

  // ---- Details -------------------------------------------------------------------------

  protected async saveDetails(): Promise<void> {
    const p = this.product();
    if (!p) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.notices.error('Some fields need attention before saving.');
      return;
    }
    const v = this.form.getRawValue();
    if (v.slug !== p.slug && p.status === 'published') {
      const ok = await this.confirm.ask({
        title: 'Change the product address?',
        message: `The product moves from /products/${p.slug} to /products/${v.slug}. Links already shared to the old address stop working.`,
        confirmLabel: 'Change address',
      });
      if (!ok) return;
    }
    const body = {
      name: v.name.trim(),
      shortName: nullable(v.shortName),
      slug: v.slug.trim(),
      shortDescription: nullable(v.shortDescription),
      description: nullable(v.description),
      collectionId: v.collectionId || null,
      manufacturer: nullable(v.manufacturer),
      garmentModel: nullable(v.garmentModel),
      garmentType: nullable(v.garmentType),
      material: nullable(v.material),
      fit: nullable(v.fit),
      fabricWeight: nullable(v.fabricWeight),
      careInstructions: linesToList(v.careInstructions),
      features: linesToList(v.features),
      isFeatured: v.isFeatured,
      displayOrder: Number(v.displayOrder) || 0,
      collectionDisplayOrder: Number(v.collectionDisplayOrder) || 0,
      seoTitle: nullable(v.seoTitle),
      seoDescription: nullable(v.seoDescription),
    };
    if (await this.actions.run('details', this.api.patch(`/products/${p.id}`, body), 'Product details saved.')) {
      this.reload();
    }
  }

  protected invalid(name: string): boolean {
    const c = this.form.get(name);
    return !!c && c.invalid && c.touched;
  }

  // ---- Prices --------------------------------------------------------------------------

  protected setSizePrice(size: string, value: string): void {
    this.sizePrices.update((all) => ({ ...all, [size]: value }));
  }

  protected async applySizePrices(): Promise<void> {
    const p = this.product();
    if (!p) return;
    const prices: Record<string, number> = {};
    const bad: string[] = [];
    for (const s of this.sizes()) {
      const cents = dollarsToCents(this.sizePrices()[s.size]);
      if (cents === null || cents < 100) bad.push(s.size);
      else prices[s.size] = cents;
    }
    if (bad.length) {
      this.notices.error(`Enter a price of at least $1.00 for: ${bad.join(', ')}.`);
      return;
    }
    const ok = await this.confirm.ask({
      title: 'Apply these prices to every color?',
      message: p.status === 'published' ? 'New prices apply to the store immediately. Orders already placed keep their prices.' : 'Every variant of each size gets the price shown.',
      details: this.sizes().map((s) => `${s.size}: ${money(prices[s.size] ?? 0)}`),
      confirmLabel: 'Apply prices',
    });
    if (!ok) return;
    if (
      await this.actions.run(
        'prices',
        this.api.post(`/products/${p.id}/prices-by-size`, { prices, saveAsDefault: this.saveAsDefault() }),
        this.saveAsDefault() ? 'Prices applied and saved as the default for future imports.' : 'Prices applied.',
      )
    ) {
      this.reload();
    }
  }

  protected setVariant(id: string, change: Partial<VariantEdit>): void {
    this.variantEdits.update((all) => ({ ...all, [id]: { ...all[id], ...change } as VariantEdit }));
  }

  protected margin(v: AdminVariant): string {
    const cents = dollarsToCents(this.variantEdits()[v.id]?.price ?? '');
    if (cents === null || v.estimatedCostCents === null) return '—';
    return money(cents - v.estimatedCostCents);
  }

  protected async saveVariants(): Promise<void> {
    const p = this.product();
    if (!p) return;
    const edits = this.variantEdits();
    const updates: Array<{ id: string; priceCents?: number; isActive?: boolean }> = [];
    for (const v of p.variants) {
      const e = edits[v.id];
      if (!e) continue;
      const cents = dollarsToCents(e.price);
      if (cents === null || cents < 100) {
        this.notices.error(`${v.colorName} / ${v.size}: enter a price of at least $1.00.`);
        return;
      }
      const update: { id: string; priceCents?: number; isActive?: boolean } = { id: v.id };
      if (cents !== v.priceCents) update.priceCents = cents;
      if (e.isActive !== v.isActive) update.isActive = e.isActive;
      if (update.priceCents !== undefined || update.isActive !== undefined) updates.push(update);
    }
    if (!updates.length) return;
    if (await this.actions.run('variants', this.api.patch(`/products/${p.id}/variants`, { updates }), `${updates.length} variant(s) updated.`)) {
      this.reload();
    }
  }

  // ---- Images --------------------------------------------------------------------------

  protected setImage(id: string, change: Partial<ImageEdit>): void {
    this.imageEdits.update((all) => ({ ...all, [id]: { ...all[id], ...change } as ImageEdit }));
  }

  protected async saveImage(image: AdminImage): Promise<void> {
    const p = this.product();
    const e = this.imageEdits()[image.id];
    if (!p || !e) return;
    const order = Number(e.displayOrder);
    if (!Number.isInteger(order) || order < 0) {
      this.notices.error('Display order must be a whole number, 0 or more.');
      return;
    }
    const body = { alt: nullable(e.alt), colorName: nullable(e.colorName), view: e.view, displayOrder: order, isHidden: e.isHidden };
    if (await this.actions.run('image', this.api.patch(`/products/${p.id}/images/${image.id}`, body), 'Image saved.')) {
      this.reload();
    }
  }

  protected async makeDefault(image: AdminImage): Promise<void> {
    const p = this.product();
    if (!p) return;
    if (await this.actions.run('image', this.api.patch(`/products/${p.id}/images/${image.id}`, { isDefault: true }), 'Main image updated.')) {
      this.reload();
    }
  }

  protected async addImage(): Promise<void> {
    const p = this.product();
    if (!p) return;
    if (this.newImage.invalid) {
      this.newImage.markAllAsTouched();
      return;
    }
    const v = this.newImage.getRawValue();
    const body = { src: v.src.trim(), alt: nullable(v.alt), view: v.view, colorName: nullable(v.colorName) };
    if (await this.actions.run('add-image', this.api.post(`/products/${p.id}/images`, body), 'Image added.')) {
      this.newImage.reset({ src: '', alt: '', view: 'front', colorName: '' });
      this.reload();
    }
  }
}
