import { Component, computed, effect, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { PolicyPage } from '@iss/shared-types';
import { catchError, forkJoin, of } from 'rxjs';
import { ApiClient } from '../../core/api';
import { Seo } from '../../core/seo';

/**
 * Renders owner-edited policy copy. One route may show several policy keys at
 * once (shipping and returns share a page). Bodies are rendered as text, never
 * as HTML, so nothing written in the admin can inject markup into the page.
 */
@Component({
  selector: 'app-policy',
  imports: [RouterLink],
  templateUrl: './policy.html',
  styleUrl: './policy.scss',
})
export class Policy {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly seo = inject(Seo);

  private readonly data = toSignal(this.route.data, { requireSync: true });

  protected readonly heading = computed(() => (this.data()['heading'] as string | undefined) ?? 'Policy');
  private readonly keys = computed(() => (this.data()['keys'] as string[] | undefined) ?? []);

  protected readonly pages = rxResource({
    params: () => this.keys(),
    stream: ({ params }) =>
      forkJoin(params.map((key) => this.api.page(key).pipe(catchError(() => of(null))))),
  });

  /** Keys that have not been written yet simply do not appear. */
  protected readonly published = computed(
    () => (this.pages.value() ?? []).filter((page): page is PolicyPage => page !== null),
  );

  protected readonly anyUnapproved = computed(() => this.published().some((page) => !page.approved));

  constructor() {
    effect(() => {
      const pages = this.published();
      this.seo.apply({
        title: this.heading(),
        description: pages[0]?.body?.slice(0, 160) ?? null,
        path: this.router.url.split('?')[0],
      });
    });
  }
}
