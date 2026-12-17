import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Seo } from '../../core/seo';

@Component({
  selector: 'app-not-found',
  imports: [RouterLink],
  template: `
    <div class="page container container--narrow">
      <h1>Page not found</h1>
      <p>The page you were after does not exist, or it may have moved.</p>
      <p class="row">
        <a class="btn" routerLink="/shop">Browse the shop</a>
        <a class="btn btn--secondary" routerLink="/">Go to the home page</a>
      </p>
      <p class="small muted">
        If you followed a link to get here, <a routerLink="/contact">let us know</a> so we can fix it.
      </p>
    </div>
  `,
})
export class NotFound {
  private readonly seo = inject(Seo);

  constructor() {
    this.seo.apply({ title: 'Page not found', noindex: true });
  }
}
