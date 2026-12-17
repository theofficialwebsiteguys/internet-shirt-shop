import { Component, computed, effect, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiClient, isNotFound } from '../../core/api';
import { Seo } from '../../core/seo';
import { ProductCard } from '../../shared/product-card';

@Component({
  selector: 'app-collection',
  imports: [RouterLink, ProductCard],
  templateUrl: './collection.html',
  styleUrl: './collection.scss',
})
export class CollectionPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(Seo);

  private readonly params = toSignal(this.route.paramMap, { requireSync: true });

  protected readonly collection = rxResource({
    params: () => this.params().get('slug') ?? undefined,
    stream: ({ params }) => this.api.collection(params),
  });

  protected readonly notFound = computed(() => isNotFound(this.collection.error()));

  constructor() {
    effect(() => {
      const collection = this.collection.value();
      if (!collection) {
        if (this.notFound()) this.seo.apply({ title: 'Collection not found', noindex: true });
        return;
      }
      this.seo.apply({
        title: collection.seoTitle || collection.name,
        description: collection.seoDescription || collection.description,
        path: `/collections/${collection.slug}`,
        image: collection.featuredImageUrl ?? collection.artworkUrl,
      });
    });
  }
}
