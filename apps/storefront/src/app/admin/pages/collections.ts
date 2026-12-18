import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { badgeClass, errorText, label, nullable } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { AdminCollection, AdminProductListItem } from '../admin-types';
import { Actions, Confirm, Notices } from '../admin-ui';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IMAGE = /^(https:\/\/\S+|\/assets\/[A-Za-z0-9/_\-.]+)$/;

function parseLinks(text: string): Array<{ label: string; url: string }> | null {
  const links: Array<{ label: string; url: string }> = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const [labelPart, ...rest] = line.split('|');
    const url = rest.join('|').trim();
    if (!labelPart?.trim() || !/^https:\/\/\S+$/.test(url)) return null;
    links.push({ label: labelPart.trim(), url });
  }
  return links;
}

@Component({
  selector: 'app-admin-collections',
  imports: [ReactiveFormsModule, FormsModule, RouterLink],
  templateUrl: './collections.html',
})
export class AdminCollections {
  private readonly api = inject(AdminApi);
  private readonly fb = inject(FormBuilder);
  private readonly confirm = inject(Confirm);
  private readonly notices = inject(Notices);
  protected readonly actions = inject(Actions);

  protected readonly collections = rxResource({ stream: () => this.api.get<AdminCollection[]>('/collections') });
  protected readonly products = rxResource({ stream: () => this.api.get<AdminProductListItem[]>('/products') });

  protected readonly list = computed(() => (this.collections.hasValue() ? this.collections.value() : []));
  protected readonly productList = computed(() => (this.products.hasValue() ? this.products.value() : []));
  protected readonly homepage = computed(() => this.list().find((c) => c.isHomepageFeatured)?.id ?? '');

  /** Collection being edited ('new' for the create form). */
  protected readonly editing = signal<string | null>(null);
  /** Product ids in display order for the collection being edited. */
  protected readonly members = signal<string[]>([]);

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(120)]],
    slug: ['', [Validators.required, Validators.pattern(SLUG), Validators.maxLength(120)]],
    description: ['', [Validators.maxLength(4000)]],
    artworkUrl: ['', [Validators.pattern(IMAGE)]],
    featuredImageUrl: ['', [Validators.pattern(IMAGE)]],
    displayOrder: [0, [Validators.min(0), Validators.max(10000)]],
    isPublished: [false],
    isFeatured: [false],
    seoTitle: ['', [Validators.maxLength(70)]],
    seoDescription: ['', [Validators.maxLength(170)]],
    marketingLinks: [''],
  });

  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Collections');
  }

  protected productName(id: string): string {
    return this.productList().find((p) => p.id === id)?.name ?? 'Unknown product';
  }

  protected startCreate(): void {
    this.form.reset({ name: '', slug: '', description: '', artworkUrl: '', featuredImageUrl: '', displayOrder: 0, isPublished: false, isFeatured: false, seoTitle: '', seoDescription: '', marketingLinks: '' });
    this.members.set([]);
    this.editing.set('new');
  }

  protected startEdit(c: AdminCollection): void {
    this.form.reset({
      name: c.name,
      slug: c.slug,
      description: c.description ?? '',
      artworkUrl: c.artworkUrl ?? '',
      featuredImageUrl: c.featuredImageUrl ?? '',
      displayOrder: c.displayOrder,
      isPublished: c.isPublished,
      isFeatured: c.isFeatured,
      seoTitle: c.seoTitle ?? '',
      seoDescription: c.seoDescription ?? '',
      marketingLinks: c.marketingLinks.map((l) => `${l.label} | ${l.url}`).join('\n'),
    });
    this.members.set([...c.products].sort((a, b) => a.collectionDisplayOrder - b.collectionDisplayOrder).map((p) => p.id));
    this.editing.set(c.id);
  }

  protected invalid(name: string): boolean {
    const c = this.form.get(name);
    return !!c && c.invalid && c.touched;
  }

  protected async save(): Promise<void> {
    const id = this.editing();
    if (!id) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const links = parseLinks(v.marketingLinks);
    if (!links) {
      this.notices.error('Marketing links: one per line as "Label | https://…".');
      return;
    }
    const body = {
      name: v.name.trim(),
      slug: v.slug.trim(),
      description: nullable(v.description),
      artworkUrl: nullable(v.artworkUrl),
      featuredImageUrl: nullable(v.featuredImageUrl),
      displayOrder: Number(v.displayOrder) || 0,
      isPublished: v.isPublished,
      isFeatured: v.isFeatured,
      seoTitle: nullable(v.seoTitle),
      seoDescription: nullable(v.seoDescription),
      marketingLinks: links,
    };
    const saved = await this.actions.run<AdminCollection>(
      'save',
      id === 'new' ? this.api.post('/collections', body) : this.api.patch(`/collections/${id}`, body),
      'Collection saved.',
    );
    if (!saved) return;
    const collectionId = id === 'new' ? saved.id : id;
    if (collectionId) {
      await this.actions.run('members', this.api.put(`/collections/${collectionId}/products`, { productIds: this.members() }));
    }
    this.editing.set(null);
    this.collections.reload();
    this.products.reload();
  }

  protected toggleMember(id: string, on: boolean): void {
    this.members.update((list) => (on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id)));
  }

  protected move(index: number, delta: number): void {
    this.members.update((list) => {
      const next = [...list];
      const target = index + delta;
      if (target < 0 || target >= next.length) return list;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  protected async setHomepage(collectionId: string): Promise<void> {
    if (await this.actions.run('homepage', this.api.post('/collections/homepage-featured', { collectionId: collectionId || null }), 'Homepage collection updated.')) {
      this.collections.reload();
    }
  }

  protected async remove(c: AdminCollection): Promise<void> {
    const ok = await this.confirm.ask({
      title: `Delete "${c.name}"?`,
      message: `Its ${c.products.length} product(s) stay in the store without a collection. Links to /collections/${c.slug} stop working.`,
      confirmLabel: 'Delete collection',
      danger: true,
    });
    if (!ok) return;
    if (await this.actions.run('delete', this.api.delete(`/collections/${c.id}`, { confirm: true }), 'Collection deleted.')) {
      if (this.editing() === c.id) this.editing.set(null);
      this.collections.reload();
      this.products.reload();
    }
  }
}
