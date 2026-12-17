import { Component, effect, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiClient } from '../../core/api';
import { Seo } from '../../core/seo';

@Component({
  selector: 'app-collections',
  imports: [RouterLink],
  templateUrl: './collections.html',
  styleUrl: './collections.scss',
})
export class Collections {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);

  protected readonly collections = rxResource({
    stream: () => this.api.collections(),
    id: 'collections-index',
  });

  constructor() {
    effect(() => {
      this.seo.apply({
        title: 'Collections',
        description: 'Shirt designs grouped into collections.',
        path: '/collections',
      });
    });
  }
}
