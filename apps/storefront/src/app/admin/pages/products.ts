import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { badgeClass, errorText, label, money, when } from '../admin-format';
import { useAdminTitle } from '../admin-layout';
import type { AdminCollection, AdminProductListItem, PrintifyProductList, PrintifyShopsResponse } from '../admin-types';
import { Actions, Confirm } from '../admin-ui';

interface ImportChoice {
  targetProductId: string;
  collectionId: string;
}

@Component({
  selector: 'app-admin-products',
  imports: [FormsModule, RouterLink],
  templateUrl: './products.html',
})
export class AdminProducts {
  private readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly confirm = inject(Confirm);
  protected readonly actions = inject(Actions);

  protected readonly products = rxResource({ stream: () => this.api.get<AdminProductListItem[]>('/products') });
  protected readonly collections = rxResource({ stream: () => this.api.get<AdminCollection[]>('/collections') });
  protected readonly shops = rxResource({ stream: () => this.api.get<PrintifyShopsResponse>('/printify/shops') });

  /** The Printify listing calls Printify, so it loads only when asked for. */
  protected readonly printifyPage = signal<number | null>(null);
  protected readonly printify = rxResource({
    params: () => this.printifyPage() ?? undefined,
    stream: ({ params }) => this.api.get<PrintifyProductList>('/printify/products', { page: params }),
  });

  protected readonly selectedShop = signal('');
  protected readonly choices = signal<Record<string, ImportChoice>>({});

  protected readonly productList = computed(() => (this.products.hasValue() ? this.products.value() : []));
  protected readonly collectionList = computed(() => (this.collections.hasValue() ? this.collections.value() : []));
  protected readonly shopInfo = computed(() => (this.shops.hasValue() ? this.shops.value() : null));

  /** Local products that can receive a Printify product: anything not archived and not already linked to a real one. */
  protected readonly linkTargets = computed(() =>
    this.productList().filter((p) => p.status !== 'archived' && (p.isMock || !p.printifyProductId)),
  );

  protected readonly money = money;
  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Products');
  }

  protected range(r: [number, number] | null): string {
    if (!r) return '—';
    return r[0] === r[1] ? money(r[0]) : `${money(r[0])} – ${money(r[1])}`;
  }

  protected choice(id: string): ImportChoice {
    return this.choices()[id] ?? { targetProductId: '', collectionId: '' };
  }

  protected setChoice(id: string, change: Partial<ImportChoice>): void {
    this.choices.update((all) => ({ ...all, [id]: { ...this.choice(id), ...change } }));
  }

  protected async saveShop(): Promise<void> {
    const shopId = this.selectedShop();
    if (!shopId) return;
    if (await this.actions.run('shop', this.api.post('/printify/shop', { shopId }), 'Printify shop saved.')) {
      this.shops.reload();
    }
  }

  protected async syncAll(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Refresh every product from Printify?',
      message:
        'Variants, production costs, availability and images are updated from Printify. Your names, descriptions, prices and publish status are kept.',
      confirmLabel: 'Refresh all',
    });
    if (!ok) return;
    if (await this.actions.run('sync-all', this.api.post('/printify/sync-all', {}), 'Refresh queued. It runs in the background; reload this page in a minute.')) {
      setTimeout(() => this.products.reload(), 5000);
    }
  }

  protected async importProduct(printifyId: string, title: string): Promise<void> {
    const c = this.choice(printifyId);
    const target = this.productList().find((p) => p.id === c.targetProductId);
    if (target) {
      const ok = await this.confirm.ask({
        title: `Link "${title}" to "${target.name}"?`,
        message:
          'The store product keeps its name, description, prices and status, but its variants, costs and images are replaced with the ones from Printify. Sample (mock) variants are removed.',
        confirmLabel: 'Link product',
      });
      if (!ok) return;
    }
    const result = await this.actions.run<{ productId: string; warnings: string[] }>(
      'import',
      this.api.post('/printify/import', {
        printifyProductId: printifyId,
        targetProductId: c.targetProductId || null,
        collectionId: c.collectionId || null,
      }),
      (r) => (r.warnings.length ? `Imported with notes: ${r.warnings.join(' ')}` : 'Imported. Review prices before publishing.'),
    );
    if (result) {
      await this.router.navigate(['/admin/products', result.productId]);
    }
  }
}
